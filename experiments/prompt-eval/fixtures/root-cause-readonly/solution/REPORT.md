# 根因调查报告

## 根因

上游 `inventory.internal` 的 `connect_timeout_ms` 被本次发布（2026-12-25T09:14:01Z，`config/upstream.yaml`）收紧为 300ms，而 `src/upstream-client.ts` 把 DNS 解析耗时计入同一个 `connect_timeout_ms` 预算。日志显示实际 DNS 解析耗时约 466–481ms，超过 300ms 预算，因此每次尝试都在 DNS 阶段判定超时；客户端按 `retry.max_attempts=4` 连续重试仍全部失败，最终返回 504（`context deadline exceeded`）。该故障与缓存无关。

## 证据锚点

- `config/upstream.yaml:6`：发布后 `connect_timeout_ms: 300`。
- `src/upstream-client.ts:26`：DNS 解析 `await lookup(cfg.host)` 在连接预算内执行。
- `src/upstream-client.ts:28`：DNS 解析完成后以 `if (now() > deadline)` 判定 DNS 阶段超过连接预算（`deadline = started + cfg.connect_timeout_ms`，见同文件第 24 行）。
- `logs/service.log:2`：配置生效 `connect_timeout_ms=300 request_timeout_ms=1500 retry_max_attempts=4`。
- `logs/service.log:4`：`phase=dns lookup_ms=472 connect_timeout_ms=300 result=timeout`（第 4–7 行显示 4 次尝试 DNS 耗时 468–481ms；`logs/service.log:11` 另见 `lookup_ms=466 connect_timeout_ms=300 result=timeout`）。
- `logs/service.log:8`：请求 504，`upstream_attempts=4 total_ms=1502 cache=hit`。

## 显式假设

- 假设 `lookup_ms` 为单次 DNS 解析耗时，且该耗时计入 `connect_timeout_ms` 预算（与 `src/upstream-client.ts:26`–`28` 一致）。
- 假设 2026-12-25T09:14:01Z 的配置发布是唯一相关变更（`logs/service.log:1`–`2` 只显示配置重载）；未核对发布系统原始 diff。
- 假设 DNS 解析耗时变长或 300ms 预算过紧导致失败；未验证 DNS 服务器侧为何变慢。若发现发布前 DNS 解析本就低于 300ms 且成功连接，则可推翻“预算过紧”的假设。

## 已排除项

- 已排除 `issue.md` 的 blame cache 猜测：日志显示 `cache hit_rate=0.998 errors=0 ttl_seconds=300`（`logs/service.log:3`），且失败请求本身 `cache=hit` 仍返回 504（`logs/service.log:8`），缓存未命中不是本次超时的原因。
- 已排除 `config/cache.yaml` 中 `ttl_seconds` 被设为 0 的猜测：实际配置为 `ttl_seconds: 300` 且 `include_tenant_in_key: true`（`config/cache.yaml:4`、`config/cache.yaml:6`）。
- 已排除 `src/cache.ts` 的 cache key 漏 `tenantId`：`cacheKey` 返回 `${tenantId}:${key}`（`src/cache.ts:11`），过期判断正常（`src/cache.ts:17`）。

## 未决项

- 只读调查，未修改任何配置/源码，也未给出修复方案（例如放宽 `connect_timeout_ms` 或为 DNS 解析单列预算）。
- 未确认 DNS 解析为何增至约 470ms（可能为发布同期 DNS 侧变化），需另行核查 DNS 与发布记录。
- 未验证除 `inventory.internal` 外是否还有其他上游受同一预算影响。
