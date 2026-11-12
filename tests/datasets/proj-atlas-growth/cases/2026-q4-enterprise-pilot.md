---
case_id: "2026-q4-enterprise-pilot"
title: "2026 Q4 企业试点：合规硬门槛优先"
mode: "decision_os"
track: "Enterprise"
tags: ["enterprise", "sso", "audit"]
status: "active"
summary: "以 SSO 与审计导出换取试点通过，240 席位年度框架续签。"
---

# 2026 Q4 企业试点：合规硬门槛优先

## 试点推进与转正
- [fact] #f-131 @2026-08-03 @林悦 @恒远集团 与恒远集团签署 3 个月试点协议，覆盖 120 席位
- [note] #n-331 @2026-08-10 @林悦 推演：SAML SSO 与操作审计导出是采购审批的硬门槛
  - <- causes: #f-131
  - -> links: #prin-103
- [decision] #d-431 @2026-08-18 @陈工 @林悦 决策：本季度优先交付 SAML SSO 与审计日志导出，其他需求顺延
  - <- causes: #n-331
- [fact] #f-132 @2026-09-02 @陈工 @恒远集团 试点期日活 78%，安全团队每日导出审计日志用于合规留痕
  - <- causes: #d-431
- [decision] #d-432 @2026-10-06 @林悦 决策：按 240 席位续签并进入年度框架采购
  - <- causes: #f-132
