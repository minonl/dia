/**
 * exposed 扫描器（v2 方案 B，2026-12-07）
 *
 * 为什么不走插件（R6 结论）：opencode 是共享 daemon，`context` hook 每个 model step 都跑；
 * 在插件里 spawn `dia msg seen` 会阻塞所有会话（60ms~3s 锁等待），且插件在 CI 无法 import、零测试。
 *
 * 判据：某会话**当前历史**里的 `type='user'` 文本含 `id=m-…`（pointer 本身就是可读的 user 消息）。
 * 「当前历史」= `seq > 最后一次 compaction`（被压缩掉的 pointer 不算，避免高估 exposed）。
 * 失败一律降级为 skipped，不改状态、不抛。
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import * as collab from "./collab.ts";

const require = createRequire(import.meta.url);
// 指针文本在 DB 里是 JSON 转义的（换行变成字面 `\\n`），`\\b`/lookbehind 都会被那个 `n` 挡住；
// 直接匹配 `id=m-…`，再由「该 id 是否属于本会话收件箱」过滤误匹配。
// 消息 id 形如 `m-mx8ocwxe-6f1417`（含连字符）：只匹配 `[a-z0-9]` 会截断成 `m-mx8ocwxe`，
// 与收件箱文件名对不上 ⇒ exposed 永远 0（2026-12-07 实测）。
const ID_RE = /id=(m-[a-z0-9-]+)/g;

export function idsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text || "").matchAll(ID_RE)) out.add(m[1]);
  return [...out];
}

export function defaultOpencodeDb(): string {
  return process.env.DIA_EXPOSE_DB || join(homedir(), ".local/share/opencode/opencode.db");
}

function openReadonly(file: string): any {
  try {
    const m = require("bun:sqlite");
    return new m.Database(file, { readonly: true });
  } catch {
    const m = require("node:sqlite");
    return new m.DatabaseSync(file, { readOnly: true });
  }
}

function all(db: any, sql: string, ...params: unknown[]): any[] {
  if (typeof db.query === "function") return db.query(sql).all(...params);
  return db.prepare(sql).all(...params);
}

export interface ExposeScanResult {
  skipped: string | null;
  scanned_sessions: number;
  marked: number;
}

/** 扫描宿主会话历史，给「指针确实进了模型请求」的消息写 exposed_at。同步（upkeep/in 都能调）。 */
export function scanExposed(opts: { now?: Date; dbFile?: string } = {}): ExposeScanResult {
  const empty = (skipped: string | null): ExposeScanResult => ({ skipped, scanned_sessions: 0, marked: 0 });
  if (process.env.DIA_EXPOSE_SCAN === "0") return empty("disabled");

  const dbFile = opts.dbFile || defaultOpencodeDb();
  // 测试/沙箱：没显式给 DIA_EXPOSE_DB 时不要读真实宿主库（否则测试会污染真实数据）
  if (!process.env.DIA_EXPOSE_DB && (process.env.DIA_ROOT || "").includes(tmpdir())) return empty("sandbox");
  if (!existsSync(dbFile)) return empty("no-db");

  // 只处理「还没 exposed 且不是终态」的消息，按收件会话分组
  const groups = new Map<string, string[]>();
  for (const m of collab.allMessages()) {
    if (m.legacy || m.exposed_at) continue;
    // 终态也要回填：closed/replied 的消息同样进过模型请求，统计口径需要它（2026-12-08 用户确认）
    if (m.archived_at) continue;
    const sid = m.to?.session_id;
    if (!sid) continue;
    const arr = groups.get(sid) ?? [];
    arr.push(m.id);
    groups.set(sid, arr);
  }
  if (!groups.size) return { skipped: null, scanned_sessions: 0, marked: 0 };

  let db: any;
  try {
    db = openReadonly(dbFile);
  } catch {
    return empty("open-failed");
  }

  let marked = 0;
  let scanned = 0;
  try {
    for (const [sid, ids] of groups) {
      const rows = all(
        db,
        `select data from session_message
          where session_id = ? and type = 'user' and data like '%id=m-%'
            and seq > (select coalesce(max(seq), 0) from session_message where session_id = ? and type = 'compaction')
          order by seq desc limit 500`,
        sid,
        sid,
      );
      scanned += 1;
      const present = new Set<string>();
      for (const r of rows) for (const id of idsIn(String(r?.data ?? ""))) present.add(id);
      const hit = ids.filter((id) => present.has(id));
      if (hit.length) marked += collab.markExposedOnly(sid, hit, opts.now);
    }
  } catch {
    return { skipped: "query-failed", scanned_sessions: scanned, marked };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return { skipped: null, scanned_sessions: scanned, marked };
}


export type ProbeState = "consumed" | "inbox_resident" | "exposed" | "absent";

export interface ProbeResult {
  id: string;
  session: string;
  state: ProbeState;
  /** dia 侧的记录（是否已写 exposed_at / 状态） */
  exposed_at?: string | null;
  msg_state?: string | null;
  /** 宿主侧证据 */
  inbox?: { row: string; delivery: string; time_created: number; age_ms: number } | null;
  history?: { seq: number } | null;
  /** 失败降级原因（DB 不可用等）；非 null 时 state 不可信 */
  skipped: string | null;
  next?: string;
}

/**
 * 只读探针：一条消息到底走到哪了。
 * 判据优先级：consumed（历史里有）> inbox_resident（还在宿主收件箱）> exposed（dia 记录过，但已不在当前历史）> absent。
 * ⚠️ 只读：不写 exposed、不改状态、不投递。
 */
export function probeMessage(msg: { id: string; to?: { session_id?: string }; exposed_at?: string; state?: string }, opts: { dbFile?: string; now?: number } = {}): ProbeResult {
  const sid = String(msg.to?.session_id || "");
  const nowMs = opts.now ?? Date.now();
  const base: ProbeResult = {
    id: msg.id, session: sid, state: "absent",
    exposed_at: msg.exposed_at ?? null, msg_state: msg.state ?? null,
    inbox: null, history: null, skipped: null,
  };
  if (!sid) return { ...base, skipped: "no-session" };
  if (process.env.DIA_EXPOSE_SCAN === "0") return { ...base, skipped: "disabled" };

  const dbFile = opts.dbFile || defaultOpencodeDb();
  if (!existsSync(dbFile)) return { ...base, skipped: "no-db" };
  let db: any;
  try { db = openReadonly(dbFile); } catch { return { ...base, skipped: "open-failed" }; }
  try {
    const inboxRow = all(db,
      `select id, payload, delivery, time_created from session_inbox
        where session_id = ? and payload like ? order by time_created desc limit 1`,
      sid, `%id=${msg.id}%`)[0];
    const hist = all(db,
      `select seq from session_message
        where session_id = ? and type = 'user' and data like ?
          and seq > (select coalesce(max(seq), 0) from session_message where session_id = ? and type = 'compaction')
        order by seq desc limit 1`,
      sid, `%id=${msg.id}%`, sid)[0];
    if (hist) {
      return { ...base, state: "consumed", history: { seq: Number(hist.seq) }, inbox: null };
    }
    if (inboxRow) {
      const tc = Number(inboxRow.time_created) || 0;
      return {
        ...base, state: "inbox_resident",
        inbox: { row: String(inboxRow.id), delivery: String(inboxRow.delivery || ""), time_created: tc, age_ms: tc ? nowMs - tc : 0 },
        next: `宿主收了但还没跑：\`dia msg deliver ${sid} ${msg.id} --wake\` 或等对方下一次回合`,
      };
    }
    if (msg.exposed_at) return { ...base, state: "exposed" };
    return { ...base, state: "absent", next: "宿主里没有这条指针（可能被 compaction 清掉 / 目标会话已换 id）" };
  } catch {
    return { ...base, skipped: "query-failed" };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** 聚合：仍在宿主收件箱里（从未物化）的 dia 消息数——给 doctor 用，一次查询。 */
export function countInboxResident(opts: { dbFile?: string } = {}): { count: number; skipped: string | null; ids: string[] } {
  if (process.env.DIA_EXPOSE_SCAN === "0") return { count: 0, skipped: "disabled", ids: [] };
  const dbFile = opts.dbFile || defaultOpencodeDb();
  if (!existsSync(dbFile)) return { count: 0, skipped: "no-db", ids: [] };
  let db: any;
  try { db = openReadonly(dbFile); } catch { return { count: 0, skipped: "open-failed", ids: [] }; }
  try {
    const rows = all(db, `select payload from session_inbox where payload like '%id=m-%'`);
    const ids = new Set<string>();
    for (const r of rows) for (const id of idsIn(String(r?.payload ?? ""))) ids.add(id);
    const live = new Set(
      collab.allMessages().filter((m) => !m.archived_at && !["closed", "replied", "expired"].includes(m.state)).map((m) => m.id),
    );
    const hit = [...ids].filter((id) => live.has(id));
    return { count: hit.length, skipped: null, ids: hit.slice(0, 20) };
  } catch {
    return { count: 0, skipped: "query-failed", ids: [] };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
