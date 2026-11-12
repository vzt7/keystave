# 2026-10-01 压测夹具说明

> 类型：自由随写 / 测试夹具说明
> 关联卷宗：`cases/stress-line-a-batches.md`, `cases/stress-line-b-batches.md`, `cases/stress-warehouse-audit.md`

## 1. 生成规则
- 三个案卷各 40 个节点，节点按时间顺序 `<- causes` 串成链条，每 10 个节点补一条 `<- supports`。
- 日期覆盖 2026 全年，用于验证时间轴 scrubber 的历史切片与 `stale` 回溯。

## 2. 用途
- 布局算法（DAG 分层 / 时序脉冲 / 实体引力 / 紧凑矩阵）在 120 节点规模下的稳定性。
- 3D 沙盘在 120 节点 + 120 边下的帧率与拾取精度。
- FTS5 检索在批次号、机台号等短标识上的召回效果。
