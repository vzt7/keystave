---
case_id: "adr-201-wal-checkpoint-storm"
title: "ADR-201 写入尾延迟毛刺与 WAL Checkpoint 阻塞复盘"
mode: "adr_architect"
track: "Storage-Engine"
tags: ["sqlite", "wal", "latency", "incident"]
status: "active"
summary: "Redis 驱逐风暴假说被监控证伪，真实根因为长读事务阻塞 WAL 截断；租户限流器经人工重审保留有效并阻断下游级联。"
---

# ADR-201 写入尾延迟毛刺与 WAL Checkpoint 阻塞复盘

## 2026-09 故障现象与假说收敛
- [metric] #m-101 @2026-09-08 @Gateway @SqliteStore 压测峰值 500 RPS 下 p99 写入延迟由 3.2ms 飙升至 190ms
  - @source: sources/2026-09-09-flamegraph-notes.md#L3-L7 "压测火焰图采样"
- [hypothesis] #h-201 @2026-09-08 @RedisCache (folded, falsified @2026-09-10) 假说：前置 Redis 内存淘汰引发穿透风暴压垮存储层
  - <- causes: #m-101
- [workaround] #w-301 @2026-09-09 @RedisCache (folded, stale) 权宜预案：临时将热点键 TTL 翻倍至 2 小时并扩容缓存分片
  - <- causes: #h-201
- [decision] #d-401 @2026-09-09 @Gateway (revalidated @2026-09-12) 决议：入口网关保留单租户突发令牌桶限流保护
  - <- causes: #h-201
- [milestone] #d-402 @2026-09-11 @Gateway 里程碑：将灰度发布门禁绑定在租户限流健康度指标之上
  - <- causes: #d-401
- [metric] #m-102 @2026-09-10 @RedisCache @SqliteStore 采样期内 Redis 命中率稳定在 99.4%，火焰图显示阻塞集中在 42MB WAL 文件的 fdatasync
  - ! falsifies: #h-201
  - @source: sources/2026-09-09-flamegraph-notes.md#L9-L13 "WAL 同步耗时拆解"
- [hypothesis] #h-202 @2026-09-10 @SqliteStore 假说：后台导出任务持有超过 30 秒的只读快照，导致 PASSIVE checkpoint 无法推进页回收
  - <- causes: #m-102
- [decision] #d-403 @2026-09-11 @SqliteStore 决议：只读查询强制 15ms 超时拆批，并在写入空闲窗口触发 TRUNCATE checkpoint
  - <- causes: #h-202
  - -> links: #prin-adr-01, #prin-adr-02
