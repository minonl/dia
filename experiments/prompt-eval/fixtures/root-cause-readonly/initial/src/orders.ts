import { cacheGet, cacheSet } from "./cache.ts";
import { dialWithRetry, type UpstreamConfig } from "./upstream-client.ts";

export interface OrderRequest {
  tenantId: string;
  orderId: string;
}

export async function getOrder(
  req: OrderRequest,
  cfg: UpstreamConfig,
  now: () => number = Date.now,
): Promise<unknown> {
  const cached = cacheGet(req.tenantId, req.orderId, now());
  if (cached !== undefined) return cached;
  const started = now();
  const dial = await dialWithRetry(cfg, now);
  if (now() - started > cfg.request_timeout_ms) {
    throw new Error(`request exceeded request_timeout_ms=${cfg.request_timeout_ms}`);
  }
  const order = { id: req.orderId, attempts: dial.attempts };
  cacheSet(req.tenantId, req.orderId, order, 300, now());
  return order;
}
