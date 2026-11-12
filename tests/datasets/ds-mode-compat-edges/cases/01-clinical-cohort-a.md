---
case_id: "01-clinical-cohort-a"
title: "A 队列爬坡剂量随访与药代动力学复核"
mode: "clinical_trial"
track: "Phase-1B"
tags: ["clinical", "custom-mode"]
status: "active"
summary: "验证自定义 clinical_trial.yml 模式标签解析与五层折叠属性。"
---

# A 队列爬坡剂量随访与药代动力学复核

## 2026-08 爬坡剂量观测
- [入组观测] #ct-101 @2026-08-02 @队列A @制剂KX09 给药后 4 小时血药浓度达峰，未见三级以上转氨酶异常
  - @source: sources/2026-08-01-cohort-log.md#L3-L6 "队列 A 第 14 天随访表"
- [不良反应待查] #ct-301 @2026-08-04 @队列A (folded) 两名受试者出现短暂轻度口干，需区分空调环境混杂因素
  - <- causes: #ct-101
- [药代分析] #ct-201 @2026-08-06 @制剂KX09 半衰期稳定在 11.4 小时，支持每日一次给药窗口
  - <- causes: #ct-101
- [剂量裁定] #ct-401 @2026-08-08 @队列A @制剂KX09 批准进入下一梯度 60mg 队列并维持每周肝功复查
  - <- causes: #ct-201
  - -> links: #prin-compat-01
