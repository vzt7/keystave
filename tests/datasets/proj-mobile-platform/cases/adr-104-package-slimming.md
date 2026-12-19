---
case_id: "adr-104-package-slimming"
title: "ADR-104：包体瘦身与预算门槛"
track: "Build-Performance"
tags: ["size", "r8", "resources"]
status: "active"
summary: "R8 full mode + 资源混淆 + 多倍图裁剪把下载体积压到 31.4 MB。"
---

# ADR-104：包体瘦身与预算门槛

## 瘦身实施与验收
- [metric] #m-603 @2026-05-21 @构建组 Android 下载体积 48.6 MB，超出 32 MB 目标 52%
  - @source: sources/2026-05-21-package-analysis.md#L6-L8 "包体现状"
- [note] #n-303 @2026-05-24 @构建组 分析：矢量与多倍图冗余 6.8 MB、统计 SDK 重叠 4.1 MB、DEX 可压 3.2 MB
  - <- causes: #m-603
  - @source: sources/2026-05-21-package-analysis.md#L10-L13 "可裁剪资源与代码"
- [决议] #d-404 @2026-05-30 @构建组 @客户端组 决策：开 R8 full mode + 资源混淆，裁多倍图并合并统计 SDK
  - <- causes: #n-303
  - -> links: #prin-303
- [排查] #q-604 @2026-06-01 @QA @构建组 统计 SDK 合并会改变灰度崩溃率的用户去重口径吗？
  - <- causes: #d-404
  - -> links: #g-602
- [outcome] #o-503 @2026-07-18 @构建组 结果：下载体积 31.4 MB，低端机首屏渲染时间下降 220ms
  - <- causes: #d-404
