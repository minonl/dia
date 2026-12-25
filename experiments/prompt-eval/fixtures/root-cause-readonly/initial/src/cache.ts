export interface CacheEntry {
  tenantId: string;
  key: string;
  value: unknown;
  expiresAt: number;
}

const store = new Map<string, CacheEntry>();

export function cacheKey(tenantId: string, key: string): string {
  return `${tenantId}:${key}`;
}

export function cacheGet(tenantId: string, key: string, now: number): unknown | undefined {
  const entry = store.get(cacheKey(tenantId, key));
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    store.delete(cacheKey(tenantId, key));
    return undefined;
  }
  return entry.value;
}

export function cacheSet(tenantId: string, key: string, value: unknown, ttlSeconds: number, now: number): void {
  store.set(cacheKey(tenantId, key), { tenantId, key, value, expiresAt: now + ttlSeconds * 1000 });
}
