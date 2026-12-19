---
case_id: "02-fieldwork"
title: "第一份作品集选题"
track: "Portfolio"
tags: ["Portfolio", "night-shift"]
status: "active"
summary: "把换班群里的实际问题做成小范围验证。"
---

# 第一份作品集选题

## 从临摹转向访谈
- [转折] #ns-201 @2026-02-28 @许禾 图书馆预约十二次，完成十次，留下六页观察记录
  - <- causes: #ns-107
- [经历] #ns-202 @2026-03-04 @宋姐 @夜班组 组员翻群聊找换班确认，连续两次把口头请求当成最终结果
  - @source: sources/02-walkthrough.md#L3-L5 "跟班观察"
- [note] #ns-203 @2026-03-06 两人对哪条回复算确认的理解不一样
  - <- supports: #ns-202
- [option] #ns-204 @2026-03-07 (draft) 做一个完整排班系统，覆盖所有班组和审批人
- [option] #ns-205 @2026-03-08 (working) 先做换班确认卡，让双方复述调换的日期和班次
  - <- depends_on: #ns-203
- [decision] #ns-206 @2026-03-09 @许禾 选确认卡作为主案例，沿用白班后的测试时段
  - <- depends_on: #ns-107, #ns-205
- [outcome] #ns-207 @2026-03-21 @宋姐 五人试用，四人能在十秒内说出谁接班，一人没注意到跨日
  - <- causes: #ns-206
  - @source: sources/02-walkthrough.md#L7-L9 "纸样试用"
