---
case_id: "popper-and-bayesian-notes"
title: "可证伪性与贝叶斯更新在工程排障中的张力"
mode: "knowledge_inquiry"
track: "Epistemology"
tags: ["popper", "bayesian", "fts5", "methodology"]
status: "active"
summary: "融合波普尔排他反例裁剪与杰恩斯概率似然更新，形成两阶段排障认识论。"
---

# 可证伪性与贝叶斯更新在工程排障中的张力

## 2026-04 原著摘录与思辨碰撞
- [摘录] #k-101 @2026-04-03 @波普尔 @猜想与反驳 理论的经验内容与它所禁止发生的可观测反例集合成正比
  - @source: sources/2026-04-03-reading-excerpts.md#L3-L5 "猜想与反驳第一章"
- [摘录] #k-102 @2026-04-06 @杰恩斯 @概率论沉思录 合理推断是在不完全信息下通过似然函数连续重分配先验权重的一致性演算
  - @source: sources/2026-04-03-reading-excerpts.md#L7-L9 "概率论沉思录第四章"
- [思辨] #k-201 @2026-04-09 @波普尔 @杰恩斯 分布式排障中构造硬反例对应证伪裁剪，而在残余候选间按 p99 指标重估概率对应似然更新
  - <- causes: #k-101, #k-102
- [存疑] #k-301 @2026-04-10 @杰恩斯 (folded) 当初始假设集合遗漏了真实底层因素（如 SQLite FTS5 trigram 锁粒度）时，纯贝叶斯收敛会产生伪确信
  - <- supports: #k-201
- [新解] #k-401 @2026-04-12 @波普尔 @杰恩斯 先以最小排他实验硬证伪剔除伪分支，再在未被证伪的假设集上执行定量权重排序
  - <- causes: #k-201
  - -> links: #prin-know-01
