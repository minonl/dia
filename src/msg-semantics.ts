/**
 * dia msg 语义单一事实源（v2，2026-12-07）
 *
 * 背景：v1 把「没送到 / 送了没人跑 / 没人处理」三种事实压进一个 `state`，并有 5 处各自
 * 实现终态判定（collab.TERMINAL、burnTerminal.want、messageStats.TERMINAL_STATES、
 * stalePending、observer.TERMINAL），导致 ack 焚正文、escalated 消失、backlog 口径漂移。
 *
 * 规则（设计见 docs/design/msg-semantics-v2.md）：
 *   - OPEN：还需要动作（pending / delivered / acked / escalated）
 *   - FINAL：已有结论（replied / closed / expired）
 *   - 可焚正文：**只有 closed**（ack 是认领，reply 是处理证据，都不焚）
 *   - 消费判定：有 delivered/exposed/acked 任一即视为「已到达过」，不再重投
 *   - 升级基准：认领后从 acked_at 重新计时（ack 是承诺，不是拖延）
 */

export type FlowState =
  | "pending"
  | "delivered"
  | "acked"
  | "replied"
  | "closed"
  | "escalated"
  | "expired"
  | "needs_info";

export interface MsgLike {
  state: FlowState | string;
  created_at?: string;
  acked_at?: string;
  delivered_at?: string;
  exposed_at?: string;
  closed_at?: string;
  replied_at?: string;
  burned_at?: string;
}

/** 还需要动作的状态（进 backlog / 进默认收件箱）。 */
export const OPEN_STATES: ReadonlySet<string> = new Set(["pending", "delivered", "acked", "escalated"]);

/** 已有结论的状态（不进 backlog）。`expired` = 正文已回收但未完结。 */
export const FINAL_STATES: ReadonlySet<string> = new Set(["replied", "closed", "expired"]);

/** 可焚正文的状态：只有 closed（v2 D1/D4）。 */
export const BURNABLE_STATES: ReadonlySet<string> = new Set(["closed"]);

export function isOpen(m: MsgLike): boolean {
  return OPEN_STATES.has(m.state);
}

export function isFinal(m: MsgLike): boolean {
  return FINAL_STATES.has(m.state);
}

export function isBurnable(m: MsgLike): boolean {
  return BURNABLE_STATES.has(m.state);
}

/** 已被消费（读取/看见/认领过）→ 不需要重投。 */
export function isConsumed(m: MsgLike): boolean {
  return Boolean(m.delivered_at || m.exposed_at || m.acked_at);
}

/**
 * 升级计时基准（毫秒）。认领过的消息从 `max(created_at, acked_at)` 起算——
 * 否则「ack 完照样 4h 后被升级」会把认领主语义抹掉（2026-12-04 实测 128 条）。
 */
export function escalationBaseMs(m: MsgLike): number | null {
  const acked = m.acked_at ? Date.parse(m.acked_at) : NaN;
  const created = m.created_at ? Date.parse(m.created_at) : NaN;
  if (!Number.isNaN(acked)) return Math.max(acked, Number.isNaN(created) ? acked : created);
  return Number.isNaN(created) ? null : created;
}
