---
case_id: "2026-q2-factory-quality"
title: "2026 Q2 代工厂质量事故与范围圈定"
mode: "decision_os"
track: "Quality"
tags: ["quality", "recall", "mes"]
status: "active"
summary: "焊膏批次异常导致虚焊，靠追溯 4 小时圈定范围，未扩散到成品仓。"
---

# 2026 Q2 代工厂质量事故与范围圈定

## 事故处置与追溯
- [incident] #inc-601 @2026-05-18 @乙厂 @赵工 老化测试不良率由 1.4% 突升至 4.2%，疑似焊膏批次异常
- [hypothesis] #h-311 @2026-05-18 @赵工 (falsified @2026-05-19) 假设：来料焊膏金属含量不达标导致虚焊
  - <- causes: #inc-601
- [fact] #f-212 @2026-05-19 @乙厂 @赵工 焊膏第三方检测合格；异常集中在 3 号贴片机台温区偏移
  - ! falsifies: #h-311
- [decision] #d-412 @2026-05-20 @赵工 @乙厂 决策：停用 3 号机台并回溯 8 天内全部批次，成品仓暂缓放行
  - <- causes: #f-212
- [outcome] #o-512 @2026-05-26 @赵工 结果：圈定 1,800 片返工，召回成本 14 万，未流出到客户
  - <- causes: #d-412
  - -> links: #prin-201
