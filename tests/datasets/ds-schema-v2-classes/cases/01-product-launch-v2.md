---
case_id: "01-product-launch-v2"
title: "北美发布目标、方案权衡与代码块容错验证"
track: "Global-Launch"
tags: ["v2", "launch", "ontology"]
status: "active"
summary: "验证 evidence/claim/question/option/decision/outcome/goal/principle 八类、maturity 轴与 Markdown 语法隔离。"
---

# 北美发布目标、方案权衡与代码块容错验证

## 2026-09 目标与前置调研

- [ ] 这是一条普通 GFM 待办事项，解析器必须忽略而不报错
- [x] 已完成本地冒烟检查

```markdown
- [fact] #fake-in-fence @2026-09-01 代码块里的示例节点绝不能被索引为真实节点
  - <- causes: #non-existent
```

<!--
- [decision] #fake-in-comment @2026-09-01 HTML 注释里的草稿也不索引
-->

- [goal] #g-01 @2026-09-01 @[New York] (settled) Q4 北美首月留存率达到 45% 且崩溃率低于 0.1%
- [fact] #e-01 @2026-09-02 @[New York] 内测 120 台设备的日志显示冷启动 P50 为 2.8s，P95 达 4.6s
  - @source: sources/2026-09-01-launch-memo.md#L1-L4 "北美内测遥测备忘"
- [note] #c-01 @2026-09-03 首屏同步拉取全量配置包是导致冷启动超标的根因
  - <- causes: #e-01
- [question] #q-01 @2026-09-03 (draft, folded) 增量配置缓存切分后是否会影响离线首开体验？
  - <- depends_on: #c-01
- [option] #opt-01 @2026-09-04 (draft, falsified @2026-09-05) 方案A：维持全量拉取但启用 Brotli 预压缩字典
  - <- supports: #c-01
- [option] #opt-02 @2026-09-04 (working) 方案B：首屏仅加载核心最小配置，非关键模块后台静默水合
  - <- supports: #c-01
- [decision] #d-01 @2026-09-05 @[New York] (settled) 拍板采用方案B最小配置首开，并配套本地兜底快照
  - <- depends_on: #g-01, #opt-02
  - ! supersedes: #opt-01
  - -> links: #prin-v2-01
- [outcome] #out-01 @2026-09-12 @[New York] (settled) 灰度发布后冷启动降至 620ms，首周留存提升至 48%
  - <- causes: #d-01
  - <- supports: #g-01
- [principle] #pc-01 @2026-09-13 (draft) 候选准则：跨洋高延迟区域一律禁止首屏阻塞式远程配置拉取
  - <- causes: #out-01
