# 2026-03-02 崩溃聚类导出说明

> 类型：自由随写 / 监控导出说明
> 关联卷宗：`cases/adr-103-crash-budget.md`

## 1. 导出窗口
- 2026-02-20 ~ 2026-03-01，灰度版本 8.12.0-rc1，共覆盖 12 万用户，其中 1,704 人至少发生过一次崩溃（1.42%）。

## 2. 崩溃 Top 5（按发生次数，同一用户可重复触发）
- `NullPointerException @ SyncWorker.applyPatch` — 4,180 次
- `ANR @ SqliteWalCheckpoint` — 1,320 次
- `IllegalStateException @ FragmentManager.commit` — 860 次
- `OOM @ ImagePipeline.decode` — 540 次
- `Timeout @ GrpcChannel.awaitReady` — 210 次

## 3. 结论
- 崩溃集中在离线同步后的补丁应用阶段，且与"弱网 + 后台唤醒"强相关。
- 8.12 的 0.3% 崩溃率预算已被击穿，需要回滚或热修。
