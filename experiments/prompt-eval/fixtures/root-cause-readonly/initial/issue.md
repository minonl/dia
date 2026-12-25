# Issue ORD-1421：订单接口超时（疑似 blame cache）

## 现象

自 2026-12-25 09:14 UTC 发布 `config-2026-12-25` 后，`orders-api` 调用上游 `inventory` 出现大量 `deadline exceeded`，P99 从 420ms 升到 1900ms。发布期间未改动业务代码。

## 初步怀疑（未验证）

- 疑似 blame cache 失效：`src/cache.ts` 的 cache key 漏了 `tenantId`，导致跨租户串缓存或缓存无法命中。
- 疑似 `config/cache.yaml` 的 `ttl_seconds` 被误设为 0，缓存每次失效后回源打爆上游。
- 请调查人优先从 cache 路径查起；以上只是猜测，未核对日志与代码，请以证据为准。
