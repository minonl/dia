import { lookup } from "node:dns/promises";
import { connect } from "node:net";

export interface UpstreamConfig {
  host: string;
  port: number;
  connect_timeout_ms: number;
  request_timeout_ms: number;
  retry: { max_attempts: number; backoff_ms: number };
}

export interface DialResult {
  socket: unknown;
  attempts: number;
  elapsedMs: number;
}

export async function dialWithRetry(cfg: UpstreamConfig, now: () => number = Date.now): Promise<DialResult> {
  let attempts = 0;
  let lastError: Error | null = null;
  for (let i = 0; i < cfg.retry.max_attempts; i++) {
    attempts++;
    const started = now();
    const deadline = started + cfg.connect_timeout_ms;
    const dnsStart = now();
    const address = await lookup(cfg.host);
    const dnsMs = now() - dnsStart;
    if (now() > deadline) {
      lastError = new Error(`dns lookup ${dnsMs}ms exceeded connect_timeout_ms=${cfg.connect_timeout_ms}`);
      await new Promise((r) => setTimeout(r, cfg.retry.backoff_ms));
      continue;
    }
    const socket = await connect({ host: address.address, port: cfg.port });
    if (now() > deadline) {
      lastError = new Error(`tcp connect exceeded connect_timeout_ms=${cfg.connect_timeout_ms}`);
      await new Promise((r) => setTimeout(r, cfg.retry.backoff_ms));
      continue;
    }
    return { socket, attempts, elapsedMs: now() - started };
  }
  throw lastError ?? new Error(`upstream dial failed after ${attempts} attempts`);
}
