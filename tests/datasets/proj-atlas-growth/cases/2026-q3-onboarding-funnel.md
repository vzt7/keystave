---
case_id: "2026-q3-onboarding-funnel"
title: "2026 Q3 新手引导漏斗：导入步骤是断点"
mode: "decision_os"
track: "Product"
tags: ["onboarding", "funnel", "ux"]
status: "active"
summary: "隐私顾虑被证伪，真实断点是格式不清；模板 + 空白项目路径把转化抬到 31%。"
---

# 2026 Q3 新手引导漏斗：导入步骤是断点

## 漏斗诊断与改造
- [fact] #f-121 @2026-07-05 @周航 注册到创建首个项目的转化率 23%，低于 35% 目标
- [note] #n-321 @2026-07-09 @周航 漏斗断点定位在"导入数据"步骤，该步放弃率 47%
  - <- causes: #f-121
- [idea] #i-221 @2026-07-11 @周航 (folded) 假说：用户不愿上传内部数据，隐私顾虑是主要阻力
  - <- causes: #n-321
- [fact] #f-122 @2026-07-14 @周航 10 场访谈中 8 场卡在"不知道要导入什么格式"，仅 4 场提到隐私
  - ! falsifies: #i-221
  - @source: sources/2026-07-14-onboarding-interviews.md#L8-L12 "访谈原始结论"
- [decision] #d-421 @2026-07-20 @周航 @林悦 决策：内置 3 个样例模板，并把"跳过导入的空白项目"放到首屏
  - <- causes: #f-122
- [outcome] #o-521 @2026-08-20 @周航 结果：创建项目转化率 23% → 31%，导入步骤放弃率降至 26%
  - <- causes: #d-421
