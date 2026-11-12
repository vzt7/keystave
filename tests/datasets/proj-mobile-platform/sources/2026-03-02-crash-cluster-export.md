# 2026-03-02 崩溃聚类导出说明

> 类型：自由随写 / 监控导出说明
> 关联卷宗：`cases/adr-103-crash-budget.md`

## 1. 导出窗口
- 2026-02-20 ~ 2026-03-01，灰度版本 8.12.0-rc1，覆盖 12 万日活。

## 2. 崩溃 Top 5（按影响用户数）
- `NullPointerException @ SyncWorker.applyPatch` — 影响 4,180 用户，崩溃率 1.42%
- `ANR @ SqliteWalCheckpoint` — 影响 1,320 用户
- `IllegalStateException @ FragmentManager.commit` — 影响 860 用户
- `OOM @ ImagePipeline.decode` — 影响 540 用户
- `Timeout @ GrpcChannel.awaitReady` — 影响 210 用户

## 3. 结论
- 崩溃集中在离线同步后的补丁应用阶段，且与"弱网 + 后台唤醒"强相关。
- 8.12 的 0.3% 崩溃率预算已被击穿，需要回滚或热修。
