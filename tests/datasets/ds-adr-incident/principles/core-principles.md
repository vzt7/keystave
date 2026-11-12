---
principles_set: "core-principles"
mode: "adr_architect"
---

# 存储与网关架构红线

## [principle] #prin-adr-01 先看内核态指标再扩容缓存
- tags: ["incident", "redis", "sqlite", "observability"]
- derived_from: ["adr-201-wal-checkpoint-storm"]
- content: 遇到存储尾延迟毛刺时，必须先核验缓存命中率与 off-CPU I/O 栈，禁止在无淘汰证据时盲目翻倍 TTL 掩盖锁争用。

## [principle] #prin-adr-02 读写分离连接严禁跨请求悬空游标
- tags: ["sqlite", "wal", "connection-pool"]
- derived_from: ["adr-201-wal-checkpoint-storm"]
- content: SQLite WAL 模式下任何未 reset 的只读 statement 都会钉死旧快照页并阻止 checkpoint 回收，连接归还池前必须强制重置。
