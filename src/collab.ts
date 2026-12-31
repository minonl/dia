// dia collab —— 会话级协作（M0：送达与可读）
//
// 设计：docs/msg-collab-m0-design.md
// 事实源：~/.dia/collab/ 下「一消息一文件」（tmp + rename）；正文在发送时复制，
// 不再依赖 --body-file 指向的临时目录。旧 `~/.dia/msg` 只读迁移到 legacy/，不猜 session id。
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import * as sem from "./msg-semantics.ts";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import * as paths from "./paths.ts";
import * as trace from "./trace.ts";
import * as msgEvents from "./msg-events.ts";
import { paneBinding, pushPointer } from "./tmux.ts";
import { apiChannelMode, apiEligible, decideWake, deliverViaApi, promoteInboxViaApi, type ApiFailureCode, type WakeBy } from "./msg-api.ts";

export type Kind = "question" | "handoff" | "notify" | "reply";
export type State = "pending" | "delivered" | "acked" | "replied" | "needs_info" | "closed" | "escalated";
export type CloseReason = "done" | "dropped" | "duplicate" | "escalated" | "no-follow-on";

/** 正文即焚的原因（只记「为什么可以不要正文了」，不记录任何正文内容）。 */
export const BURN_REASONS = ["acked", "replied", "closed", "timeout", "undeliverable"] as const;
export type BurnReason = typeof BURN_REASONS[number];

const KINDS: Kind[] = ["question", "handoff", "notify", "reply"];
const CLOSE_REASONS: CloseReason[] = ["done", "dropped", "duplicate", "escalated", "no-follow-on"];
const TERMINAL: State[] = ["replied", "closed", "escalated"];
const MAX_BODY = 256 * 1024;
const INLINE_BODY = 64 * 1024;
/** 「目标会话不存在」的判死宽限期：留给「先发消息、会话稍后才启动」的余地。 */
const UNDELIVERABLE_GRACE_MS = 10 * 60_000;
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
/** ACP 后台通知子命令（`dia msg notify-acp <session> <id>`）：由 startAcpNotify spawn，不面向用户。 */
export const ACP_NOTIFY_ENTRY = "notify-acp";
/** 短重试子命令（`dia msg retry-soon <id>`）：由 spawnRetrySoon 拉起，用户也可手动跑一次。 */
export const RETRY_SOON_ENTRY = "retry-soon";
/** promote 定时子命令（`dia msg promote-soon <id>`）：notify 入队后由 spawnPromoteSoon 拉起，到窗口准点唤醒。 */
export const PROMOTE_SOON_ENTRY = "promote-soon";

/** notify 入队后多久自动 promote（唤醒）——默认 60s（旧默认 300s：实测 dws-hub 通知创建→会话可见
 *  median 8.8min / p90 10.8min，太慢）。可用 `DIA_MSG_PROMOTE_AFTER_MS` 覆盖（0 = 关闭 promote）。 */
export function promoteWindowMs(): number {
  const raw = process.env.DIA_MSG_PROMOTE_AFTER_MS;
  if (raw === undefined || raw === "") return 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60_000;
}

/** 短重试节奏：15s → 30s → 60s（每条各自 ±20% jitter），总 TTL 120s。
 *  为什么需要：`E_API_BUSY` 之后只靠 `dia job`（300s 粒度）时，question/handoff 最坏要等数分钟才把人叫醒。 */
export const RETRY_SOON_DELAYS_MS = [15_000, 30_000, 60_000];
export const RETRY_SOON_TTL_MS = 120_000;
/** 总尝试上限：与 `retryDue()` 的 `max` 同一口径（attempts>=3 时 dia job 也不再重投），
 *  避免短重试把消息的尝试次数刷超、反而让常规重投彻底失效。 */
export const RETRY_SOON_MAX_ATTEMPTS = 3;

export interface ActorRef {
  session_id: string;
  display_name?: string;
  host?: string;
  cwd?: string;
}

export interface MessageV2 {
  schema: 2;
  id: string;
  thread_id: string;
  seq: number;
  from: ActorRef;
  to: ActorRef;
  /** 原始路由地址（如 `track:tr-x`）；只在经路由发送时写，老消息无此键 */
  to_addr?: string;
  /** 解析后的会话 id（`to.session_id` 的显式副本，便于读者不猜） */
  to_resolved?: string;
  kind: Kind;
  subject: string;
  body?: string;
  body_ref?: string;
  body_bytes?: number;
  body_missing?: boolean;
  refs?: Record<string, string>;
  requires_reply: boolean;
  deadline?: string;
  hops: number;
  reply_to?: string;
  idempotency_key: string;
  created_at: string;
  state: State;
  /** v2：归档时间（超过 DIA_MSG_ARCHIVE_MS 后默认列表/统计不再计入） */
  archived_at?: string;
  /** v2：ack 的语义（claim=认领，done=历史语义「已处理并焚正文」；缺省=历史数据） */
  ack_kind?: "claim" | "done";
  delivered_at?: string;
  /** 模型看到（hook/显式回执）的时间；送达三态：delivered → exposed → acked */
  exposed_at?: string;
  /** 首次被处理的时间（ack/reply/close 时若未 delivered 则补写） */
  first_touch_at?: string;
  /** 到达时快照的优先级（0=P0 最高，3=P3），避免任务状态变化回溯改写历史消息 */
  class_snapshot?: number;
  class_why?: string[];
  acked_at?: string;
  replied_at?: string;
  closed_at?: string;
  closure_reason?: CloseReason;
  reply_id?: string;
  transport: "file" | "tmux" | "acp" | "webhook" | "opencode-api";
  /** 传输层确认注入的时间（≠ 被模型看到；exposed_at 才是） */
  injected_at?: string;
  /** 本次发送的投递结果（不持久化语义，仅返回给调用方显示） */
  notify?: { channel: "tmux" | "webhook" | "acp" | "opencode-api" | "mailbox-only"; reason?: string };
  /** opencode-api 成功入队的时间（**仅可观测**；去重靠 `injected_at`，不靠这个字段） */
  api_queued_at?: string;
  /** api 投递元信息：resume=false 只入队、不唤醒，token 不涨；wake_by 说明 resume 来自 kind / requires-reply / 显式覆盖 / promote */
  api_delivery?: { resume: boolean; delivery?: "steer" | "queue"; at: string; message_id?: string; duration_ms?: number; wake_by?: WakeBy };
  /** 唤醒的**显式覆盖**：`--wake` 落 true / `--no-wake` 落 false；**缺省 = 按 kind 自动**（老消息无此键） */
  wake?: boolean;
  /** 队列解冻：notify 入队超过窗口仍未消费 → 提升为唤醒一次；写后重投沿用 wake=true（wake_by=promote） */
  promoted_at?: string;
  /** 投递尝试（P2：重投/复盘用） */
  attempts?: number;
  last_attempt_at?: string;
  next_retry_at?: string;
  /** 最后一次失败的错误码（`inject.exhausted` 里要能说清「为什么放弃了」） */
  last_error?: string;
  /** 放弃投递的时间：重投次数预算或 TTL 用尽后由 `retryDue` 写入。
   *  一旦写入，常规重投不再挑这条（但人工 `dia msg deliver` 仍可抢救，正文也不会被焚）。 */
  exhausted_at?: string;
  /** 为什么放弃：`attempts`（次数预算）/ `ttl`（硬 TTL） */
  exhausted_reason?: string;
  escalated_at?: string;
  /** 正文即焚：清空 body 的时间（老消息无此键） */
  burned_at?: string;
  /** 为什么焚：acked（已确认）/ timeout（超时升级）/ undeliverable（投不出去） */
  burn_reason?: BurnReason;
  /** 焚**之前**正文的 sha256（十六进制，全量）；清空后仍可核对「当时收到的是不是这封」 */
  body_sha256?: string;
  legacy?: boolean;
  legacy_to?: string;
}

export interface SessionRecord {
  schema: 1;
  session_id: string;
  host: string;
  display_name: string;
  cwd: string;
  started_at: string;
  last_seen: string;
  capabilities: string[];
  address: string;
  /** tmux 可达性（可失效的提示通道；身份以 pane+pid+cwd 指纹校验） */
  pane?: string;
  pane_pid?: string;
  pane_start?: string;
  pane_cwd?: string;
  /** ACP 投递命令（由 `DIA_ACP_CMD` 在 whoami 时读入，如 `opencode acp`）。
   *  没设就没有这个字段 —— 不探测进程、不按 host 猜。当前只打通 opencode v2 `session/load`。 */
  acp_cmd?: string;
}

export interface SendOptions {
  from?: string;
  to: string;
  /** 原始地址（`track:…` / `group:…`）；给了才在消息里落 to_addr/to_resolved */
  toAddr?: string;
  toResolved?: string;
  kind?: Kind;
  subject: string;
  body?: string;
  bodyFile?: string;
  refs?: Record<string, string>;
  requiresReply?: boolean;
  deadline?: string;
  threadId?: string;
  replyTo?: string;
  idempotencyKey?: string;
  hops?: number;
  name?: string;
  /** 到达时快照的优先级（0=P0 … 3=P3）；由调用方按发送者任务 eff 计算 */
  classSnapshot?: number;
  classWhy?: string[];
  /** 唤醒目标会话（`resume:true`，会烧 token）；默认 false 只入队 */
  wake?: boolean;
}

export interface InboxOptions {
  unread?: boolean;
  all?: boolean;
  /** 默认不列出「已认领」的消息（正文可读，避免每次 `dia in` 重读全部已认领正文） */
  includeAcked?: boolean;
  /** 默认不列出已归档（>365d）消息 */
  includeArchived?: boolean;
  /** 默认不列出「已升级的 notify」（FYI 噪音；`--include-fyi` 才看） */
  includeFyi?: boolean;
  limit?: number;
  sort?: "arrival" | "priority";
  classes?: number[];
}

const root = () => join(paths.diaHome(), "collab");
const sessionsDir = () => join(root(), "sessions");
const inboxRoot = () => join(root(), "inbox");
const bodiesDir = () => join(root(), "bodies");

function now(): string { return new Date().toISOString(); }
function newId(prefix: string): string { return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`; }
function ensureDir(dir: string): void { mkdirSync(dir, { recursive: true, mode: 0o700 }); }

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return null; }
}

function writeAtomic(path: string, data: string): void {
  ensureDir(dirname(path));
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(2).toString("hex")}`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

// 跨平台没有 flock；用 O_EXCL 锁文件 + 短重试。进程崩溃留下的锁超过 30s 视为陈旧。
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withLock<T>(name: string, fn: () => T): T {
  const dir = join(root(), ".locks");
  ensureDir(dir);
  const safe = name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 100);
  const lock = join(dir, `${safe}.lock`);
  const token = `${process.pid}-${Math.random().toString(16).slice(2)}`;
  // 陈旧判定：有 pid 且进程活着 → 永不判陈旧；进程已死 → 立即回收；老格式（无 pid）→ mtime > 30s
  const stale = () => {
    try {
      const raw = readFileSync(lock, "utf8");
      const info = (() => { try { return JSON.parse(raw); } catch { return null; } })();
      if (info?.pid) { try { process.kill(info.pid, 0); return false; } catch { return true; } }
      return Date.now() - statSync(lock).mtimeMs > 30_000;
    } catch { return false; }
  };
  let fd: number | undefined;
  for (let i = 0; i < 150; i++) {
    try { fd = openSync(lock, "wx", 0o600); break; }
    catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      try { if (stale()) rmSync(lock, { force: true }); } catch { /* ignore */ }
      sleep(20);
    }
  }
  if (fd === undefined) throw new Error(`E_LOCK: 获取锁超时（${name}）`);
  try {
    try { writeFileSync(lock, JSON.stringify({ pid: process.pid, token, at: Date.now() }), { mode: 0o600 }); } catch { /* ignore */ }
    return fn();
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
    try {
      const info = JSON.parse(readFileSync(lock, "utf8"));
      if (!info?.token || info.token === token) rmSync(lock, { force: true });
    } catch { /* ignore */ }
  }
}

export function normalizeSessionId(raw: string): string {
  const id = String(raw || "").trim();
  if (!SESSION_RE.test(id) || id.includes("..")) throw new Error(`E_SESSION_ID: 非法会话标识 ${id || "(empty)"}`);
  return id;
}

/** 身份解析顺序：--session > DIA_SESSION_ID > OPENCODE_SESSION_ID > 明确报错。
 *  ⚠️ 不按 cwd/标题猜；不打印 env 值（R37）。 */
export function resolveSessionId(explicit?: string): string {
  const id = explicit || process.env.DIA_SESSION_ID || process.env.OPENCODE_SESSION_ID;
  if (!id) throw new Error("E_NO_SESSION: 未找到会话标识（--session / DIA_SESSION_ID / OPENCODE_SESSION_ID）");
  return normalizeSessionId(id);
}

function detectHost(): string {
  if (process.env.OPENCODE_SESSION_ID) return "opencode";
  return "cli";
}

function defaultDisplayName(id: string, host: string): string {
  return `${host}:${id.slice(-6)}`;
}

export function sessionFile(id: string): string { return join(sessionsDir(), `${normalizeSessionId(id)}.json`); }

/** 全部会话记录（坐席/在线判定用；脏文件容错跳过） */
export function listSessions(): SessionRecord[] {
  const dir = sessionsDir();
  if (!existsSync(dir)) return [];
  const out: SessionRecord[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const rec = readJson<SessionRecord>(join(dir, f));
    if (rec && SESSION_RE.test(rec.session_id)) out.push(rec);
  }
  return out.sort((a, b) => a.session_id.localeCompare(b.session_id));
}

export function readSession(id: string): SessionRecord | null {
  return readJson<SessionRecord>(sessionFile(id));
}

function actorOf(id: string): ActorRef {
  const rec = readSession(id);
  return {
    session_id: id,
    display_name: rec?.display_name || defaultDisplayName(id, detectHost()),
    host: rec?.host || detectHost(),
    cwd: rec?.cwd,
  };
}

/** 注册/刷新当前会话；只写会话记录，不碰消息。 */
export function whoami(opts: { session?: string; name?: string; cwd?: string } = {}): SessionRecord {
  const id = resolveSessionId(opts.session);
  return withLock(`session-${id}`, () => {
    const prev = readSession(id);
    const host = prev?.host || detectHost();
    const rec: SessionRecord = {
      schema: 1,
      session_id: id,
      host,
      display_name: opts.name || prev?.display_name || defaultDisplayName(id, host),
      cwd: opts.cwd || prev?.cwd || process.cwd(),
      started_at: prev?.started_at || now(),
      last_seen: now(),
      capabilities: ["msg:v2"],
      address: `session:${id}`,
      // 只有本进程确实在 tmux 里才覆盖 pane 绑定；否则保留上次的（否则任意 `dia msg inbox` 都会把绑定抹掉，
      // 实测：注册后从外部读一次收件箱，push 就退化成 no-pane）
      ...(paneBinding() || {
        pane: prev?.pane, pane_pid: prev?.pane_pid, pane_start: prev?.pane_start, pane_cwd: prev?.pane_cwd,
      }),
      // ACP 通道只认显式环境变量（DIA_ACP_CMD="opencode acp"）；未设则沿用上次记录，不猜测、不探测进程
      ...(process.env.DIA_ACP_CMD ? { acp_cmd: process.env.DIA_ACP_CMD } : (prev?.acp_cmd ? { acp_cmd: prev.acp_cmd } : {})),
    };
    writeAtomic(sessionFile(id), JSON.stringify(rec, null, 1) + "\n");
    return rec;
  });
}

function messageFile(sessionId: string, id: string): string {
  return join(inboxRoot(), normalizeSessionId(sessionId), `${id}.json`);
}

function listInboxFiles(sessionId: string): string[] {
  const dir = join(inboxRoot(), normalizeSessionId(sessionId));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => join(dir, f));
}

function readAll(sessionId: string): { msg: MessageV2; path: string }[] {
  const dir = join(inboxRoot(), normalizeSessionId(sessionId));
  if (!existsSync(dir)) return [];
  const out: { msg: MessageV2; path: string }[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const path = join(dir, f);
    const msg = readJson<MessageV2>(path);
    if (msg) out.push({ msg, path });
  }
  // 到达序：解析成 epoch（历史消息可能带 +08:00，字典序会排错），再以 id 稳定兜底
  const ms = (m: MessageV2) => { const t = Date.parse(m.created_at); return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t; };
  return out.sort((a, b) => ms(a.msg) - ms(b.msg) || a.msg.id.localeCompare(b.msg.id));
}

/** 全部 v2 消息（跨收件箱）；stats/观察器用
 *  ⚠️ 只认 `ses_*` 收件箱：旧版 `dia out --to <人名>` 会落下 `inbox/<人名>/` 这种孤儿目录，
 *  扫进来会让 board/stats 把「不是会话的东西」当会话统计（也会让 board 列出非法 id）。 */
export function allMessages(): MessageV2[] {
  const out: MessageV2[] = [];
  for (const sid of allSessionsWithInbox()) {
    if (!SESSION_RE.test(sid) || !/^ses_/.test(sid)) continue; // 脏目录容错 + 只认会话 id 形状
    try { out.push(...readAll(sid).map((x) => x.msg)); } catch { /* skip */ }
  }
  return out;
}

function allSessionsWithInbox(): string[] {
  if (!existsSync(inboxRoot())) return [];
  return readdirSync(inboxRoot(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

function findIn(sessionId: string, id: string): { msg: MessageV2; path: string } | null {
  return readAll(sessionId).find((x) => x.msg.id === id) || null;
}

function findAny(id: string): { msg: MessageV2; path: string } | null {
  for (const sid of allSessionsWithInbox()) {
    const hit = findIn(sid, id);
    if (hit) return hit;
  }
  return null;
}

function threadMessages(threadId: string): MessageV2[] {
  const out: MessageV2[] = [];
  for (const sid of allSessionsWithInbox()) for (const x of readAll(sid)) if (x.msg.thread_id === threadId) out.push(x.msg);
  return out.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.seq - b.seq);
}

function validateKind(raw?: string): Kind {
  const kind = (raw || "notify") as Kind;
  if (!KINDS.includes(kind)) throw new Error(`E_KIND: 不支持的类型 ${raw}`);
  return kind;
}

function readBody(opts: SendOptions): { body?: string; body_ref?: string; body_bytes: number } {
  if (opts.body && opts.bodyFile) throw new Error("E_USAGE: --body 与 --body-file 只能给一个");
  if (!opts.bodyFile) {
    const bytes = Buffer.byteLength(opts.body || "");
    if (bytes > MAX_BODY) throw new Error(`E_USAGE: body 超过 ${MAX_BODY} 字节，请拆分或引用文件`);
    return { body: opts.body, body_bytes: bytes };
  }
  if (!existsSync(opts.bodyFile)) throw new Error(`E_USAGE: body file 不存在: ${opts.bodyFile}`);
  const buf = readFileSync(opts.bodyFile);
  if (buf.byteLength > MAX_BODY) throw new Error(`E_USAGE: body 超过 ${MAX_BODY} 字节，请拆分或引用文件`);
  return { body: buf.toString("utf8"), body_bytes: buf.byteLength };
}

/** `dia out --to` 的收件人约束：与 `dia msg send` 同口径（v2 只认 `ses_*` 会话 id）。
 *  显式调用它，不要依赖 normalizeSessionId 的宽松规则——那条接受任何 `^[A-Za-z0-9][A-Za-z0-9_.-]*`，
 *  旧脚本 `dia out --to <人名>` 就会静默造出 `inbox/<人名>/` 孤儿消息。 */
export function normalizeTo(raw: string): string {
  const id = String(raw || "").trim().replace(/^session:/, "");
  if (!/^ses_[A-Za-z0-9_.-]+$/.test(id) || id.includes("..")) {
    throw new Error(`E_USAGE: 收件人必须是会话 id（形如 ses_xxx / session:ses_xxx），收到 ${JSON.stringify(raw ?? "")}`);
  }
  return id;
}

export function send(opts: SendOptions): MessageV2 {
  const from = resolveSessionId(opts.from);
  const to = normalizeTo(opts.to);
  if (!opts.subject) throw new Error("E_USAGE: --subject 必填");
  const kind = validateKind(opts.kind);
  if (opts.deadline && Number.isNaN(new Date(opts.deadline).getTime())) throw new Error(`E_USAGE: 非法 deadline: ${opts.deadline}`);
  whoami({ session: from, name: opts.name });
  const threadId = opts.threadId || newId("th");
  const body = readBody(opts);

  const saved = withLock(`thread-${threadId}`, () => {
    const existing = threadMessages(threadId);
    const seq = existing.length ? Math.max(...existing.map((m) => m.seq)) + 1 : 1;
    const idempotencyKey = opts.idempotencyKey || `${threadId}#${seq}`;
    const dup = existing.find((m) => m.idempotency_key === idempotencyKey && m.to.session_id === to && m.from.session_id === from);
    if (dup) {
      trace.snapshot("send.idempotent-hit", { id: dup.id, thread: threadId, idempotency_key: idempotencyKey, state: dup.state });
      return dup;
    }

    const id = newId("m");
    // 留痕（旁路）：正文大小/优先级依据这类细节走 verbose 日志，不进事件流（事件流字段有 trace 依赖）
    trace.snapshot("send.begin", {
      id, thread: threadId, seq, from, to, kind,
      body_bytes: body.body_bytes, inline: body.body_bytes <= INLINE_BODY,
      class: opts.classSnapshot, why: opts.classWhy, idempotency_key: idempotencyKey,
    });
    let bodyRef: string | undefined;
    if (body.body !== undefined && body.body_bytes > INLINE_BODY) {
      bodyRef = stashBody(id, body.body);
    }
    const msg: MessageV2 = {
      schema: 2,
      id,
      thread_id: threadId,
      seq,
      from: actorOf(from),
      to: actorOf(to),
      // 只在路由发送时落这两个键：老路径（--to ses_x）字节不变
      ...(opts.toAddr ? { to_addr: opts.toAddr, to_resolved: opts.toResolved || to } : {}),
      kind,
      subject: opts.subject,
      body: bodyRef ? undefined : body.body,
      body_ref: bodyRef,
      body_bytes: body.body_bytes,
      refs: opts.refs && Object.keys(opts.refs).length ? opts.refs : undefined,
      requires_reply: opts.requiresReply ?? kind === "question",
      deadline: opts.deadline,
      hops: opts.hops ?? 0,
      reply_to: opts.replyTo,
      idempotency_key: idempotencyKey,
      created_at: now(),
      state: "pending",
      ...(opts.classSnapshot !== undefined ? { class_snapshot: opts.classSnapshot, class_why: opts.classWhy } : {}),
      transport: "file",
      ...(opts.wake !== undefined ? { wake: opts.wake } : {}),
    };
    try {
      writeAtomic(messageFile(to, id), JSON.stringify(msg, null, 1) + "\n");
    } catch (e: any) {
      trace.fact({ event: "send.failed", msg_id: id, thread_id: threadId, actor: from, error_code: e?.code || "E_WRITE",
        note: String(e?.message || e).slice(0, 200) });
      throw e;
    }
    trace.fact({ event: "send.accepted", msg_id: id, thread_id: threadId, actor: from, to_state: "pending", transport: "file" });
    return msg;
  });

  // push 只做「叫醒一轮」：失败/无 pane 都不阻断发送，结果只记录（不写 acked）
  const notified = notify(saved);
  trace.snapshot("send.notified", { id: saved.id, channel: notified.notify?.channel, reason: notified.notify?.reason,
    attempts: notified.attempts, injected: !!saved.injected_at });
  return notified;
}

/** 记录一次投递尝试（失败按 60s×2^n 退避，封顶 10min；成功后清空退避）。 */
function recordAttempt(msg: MessageV2, attempt: number, errorCode?: string) {
  const hit = findIn(msg.to.session_id, msg.id);
  if (!hit || hit.msg.legacy) return;
  hit.msg.attempts = attempt;
  hit.msg.last_attempt_at = now();
  if (errorCode) {
    hit.msg.last_error = errorCode;
    hit.msg.next_retry_at = new Date(Date.now() + Math.min(600_000, 60_000 * 2 ** (attempt - 1))).toISOString();
  } else {
    delete hit.msg.next_retry_at;
  }
  writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
}

/** 唤醒决定的**唯一**入口（载体：消息上的显式覆盖 / requires_reply / kind）。
 *  notify() 在**选通道之前**算一次，然后把 `wake` 传给每条通道：
 *  只有「靠提交/跑完整轮送达」的通道（tmux / ACP）需要它，opencode-api 自己也能按 kind 决定 resume，
 *  但两边必须同源，否则就会出现「tmux 烧 token、api 只入队」这种同一封信两种语义。 */
export function wakeDecisionFor(msg: { kind: string; wake?: boolean; requires_reply?: boolean; promoted_at?: string }): { wake: boolean; by: WakeBy } {
  const override = typeof msg.wake === "boolean" ? msg.wake : undefined;
  if (override === undefined && msg.promoted_at) return { wake: true, by: "promote" };
  return decideWake(msg.kind, { override, requiresReply: msg.requires_reply === true });
}

/** 唤醒闸门：`wake===false` 时属于「只告知」的消息，tmux/ACP 一律不走（它们只能靠注入+提交送达，
 *  等价于强制唤醒）。跳过也要留痕（`inject.skipped` + `skip_reason`），否则运维会以为 tmux 坏了。 */
function skipWake(msg: MessageV2, transport: "tmux" | "acp", by: WakeBy): void {
  trace.fact({
    event: "inject.skipped", msg_id: msg.id, thread_id: msg.thread_id, transport,
    skip_reason: "kind", note: `skip_reason=kind wake_by=${by}`,
  });
}

/** 尽力注入一次消息指针；返回带 notify 结果的消息快照。
 *  通道优先级：tmux(pane) → ACP(仅 opencode + acp_cmd) → webhook → opencode-api → mailbox-only。
 *  **唤醒闸门在选通道之前**：`decideWake` 为 false 的消息跳过 tmux/ACP（它们只能靠提交送达），
 *  继续走 webhook / opencode-api(`resume:false`) / mailbox。
 *  webhook 排在新通道之前：已经配了 webhook 的机器行为完全不变（向后兼容优先）。
 *  **降级到 mailbox-only 一定写 `inject.failed`**（error_code 至少 E_NO_CHANNEL）——静默降级是之前的 bug。 */
function notify(msg: MessageV2): MessageV2 {
  const rec = readSession(msg.to.session_id);
  const apiMode = apiChannelMode();
  // 会话没登记（rec=null）也要能按 ses_* id 试 API —— 给 apiEligible 一个只有 session_id 的壳
  const apiRec = rec ?? { session_id: msg.to.session_id };
  const api = apiEligible(apiRec, apiMode);
  // 开关 off 与「本来就不够格（非 opencode / 非 ses_ id）」要能分开：前者是急停，后者是没通道
  const apiOff = apiMode === "off" && apiEligible(apiRec, "auto").ok;
  const decision = wakeDecisionFor(msg);
  if (rec?.pane) {
    if (!decision.wake) skipWake(msg, "tmux", decision.by);
    else {
      const r = tryTmux(msg, rec.pane);
      if (r.ok) return r.msg;
      // tmux 失败（忙/离线/未验证）但还有别的通道可用 → 继续往下走；一个都没有就保留 tmux 的错误码
      const hasAcp = rec.host === "opencode" && !!rec.acp_cmd;
      if (!process.env.DIA_MSG_WEBHOOK_URL && !hasAcp && !api.ok) return r.msg;
    }
  }
  // 异步 ACP：send 立即返回，子进程在后台跑完整一轮（= 强唤醒，所以同样受闸门约束）
  if (rec?.host === "opencode" && rec.acp_cmd) {
    if (decision.wake) return startAcpNotify(msg, rec);
    skipWake(msg, "acp", decision.by);
  }
  if (process.env.DIA_MSG_WEBHOOK_URL) return tryWebhook(msg, process.env.DIA_MSG_WEBHOOK_URL);
  if (api.ok) return tryOpencodeApi(msg, rec, decision);
  return mailboxOnly(msg, apiOff ? "E_API_OFF" : "E_NO_CHANNEL");
}

/** 降级到纯邮箱：必须留事件，否则 `dia msg trace` 什么都看不到。 */
function mailboxOnly(msg: MessageV2, reason: string): MessageV2 {
  const attempt = (msg.attempts || 0) + 1;
  trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "mailbox", attempt, error_code: reason });
  msg.notify = { channel: "mailbox-only", reason };
  return msg;
}

/** 把 ACP 投递丢到 detached 子进程，立刻返回 `notified=acp(queued)`；
 *  子进程跑完会写 `inject.verified` / `inject.failed`（transport=acp）。
 *  子进程 stdout/stderr 落 `collab/deliver/acp-auto-<id>.log`（手动投递是 `deliver-<id>.log`）——
 *  自动通道原来用 `stdio:"ignore"`，verbose 日志全丢，出问题只能看到一行事件码。 */
function startAcpNotify(msg: MessageV2, rec: SessionRecord): MessageV2 {
  const attempt = (msg.attempts || 0) + 1;
  trace.fact({ event: "inject.attempted", msg_id: msg.id, thread_id: msg.thread_id, transport: "acp", attempt });
  let logPath: string | undefined;
  let fd: number | undefined;
  try {
    logPath = join(root(), "deliver", `acp-auto-${msg.id}.log`);
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    fd = openSync(logPath, "a", 0o600);
    const child = spawn(process.execPath, [process.argv[1], "msg", ACP_NOTIFY_ENTRY, msg.to.session_id, msg.id], {
      detached: true, stdio: ["ignore", fd, fd], cwd: rec.cwd || process.cwd(),
      env: { ...process.env, DIA_ACP_CMD: rec.acp_cmd || "" },
    });
    child.unref();
  } catch (e: any) {
    trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "acp", attempt, error_code: "E_ACP_SPAWN" });
    msg.notify = { channel: "mailbox-only", reason: "E_ACP_SPAWN" };
    return msg;
  } finally {
    // 父进程必须关掉自己的 fd 副本，否则日志句柄一直挂着（子进程已 dup 了一份）
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
  msg.notify = { channel: "acp", reason: "queued" };
  return msg;
}

/** CLI `dia msg notify-acp <session> <id>` 的实现：同步跑完一轮 ACP，失败只记事件、不抛到用户面前。
 *  返回结果供子进程 exit code 用（0=投递成功）。
 *  注意：不走 v1 `msg.markDelivered`（v1 有独立 msgRoot）；v2 的 delivered 由 ACP 一轮成功即证明。 */
export async function acpNotify(sessionId: string, id: string): Promise<{ ok: boolean; reason?: string }> {
  const sid = normalizeSessionId(sessionId);
  const rec = readSession(sid);
  const attempt = (findIn(sid, id)?.msg.attempts || 0) + 1;
  const errorCode = (e: any): string => {
    const s = String(e?.message || e || "");
    // spawn 失败（二进制不存在/无执行权限）必须单独成码：这类失败是配置错误，不是网络/协议错误
    if (/E_ACP_SPAWN/.test(s)) return "E_ACP_SPAWN";
    if (/-32602|session not found/i.test(s)) return "E_ACP_NO_SESSION";
    if (/E_ACP: timeout/.test(s)) return "E_ACP_TIMEOUT";
    if (/E_ACP: exited/.test(s)) return "E_ACP_EXITED";
    if (/E_NO_ACP/.test(s)) return "E_NO_ACP";
    return "E_ACP";
  };
  try {
    if (!rec?.acp_cmd || rec.host !== "opencode") throw new Error("E_NO_ACP: 目标会话无 opencode acp_cmd");
    const { deliverAcpSession } = await import("./msg-acp.ts");
    await deliverAcpSession(sid, rec.acp_cmd, rec.cwd || process.cwd(), id,
      Number(process.env.DIA_ACP_TIMEOUT_MS || process.env.DIA_ACP_TIMEOUT || 300_000));
    trace.fact({ event: "inject.verified", msg_id: id, thread_id: findIn(sid, id)?.msg.thread_id, transport: "acp", attempt });
    const hit = findIn(sid, id);
    if (!hit) return { ok: true };
    recordAttempt(hit.msg, attempt);
    if (!hit.msg.legacy && !hit.msg.injected_at) {
      hit.msg.injected_at = now();
      hit.msg.transport = "acp";
      writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
    }
    return { ok: true };
  } catch (e: any) {
    const code = errorCode(e);
    trace.fact({ event: "inject.failed", msg_id: id, thread_id: findIn(sid, id)?.msg.thread_id, transport: "acp", attempt, error_code: code });
    const hit = findIn(sid, id);
    if (hit) recordAttempt(hit.msg, attempt, code);
    return { ok: false, reason: code };
  }
}

function tryTmux(msg: MessageV2, pane: string): { ok: boolean; msg: MessageV2 } {
  const attempt = (msg.attempts || 0) + 1;
  trace.fact({ event: "inject.attempted", msg_id: msg.id, thread_id: msg.thread_id, transport: "tmux", attempt });
  const r = pushPointer(pane, { id: msg.id, subject: msg.subject, session: msg.to.session_id });
  if (!r.ok) {
    trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "tmux", attempt, error_code: r.code });
    recordAttempt(msg, attempt, r.code);
    msg.notify = { channel: "mailbox-only", reason: r.code };
    return { ok: false, msg };
  }
  trace.fact({ event: "inject.verified", msg_id: msg.id, thread_id: msg.thread_id, transport: "tmux", attempt });
  recordAttempt(msg, attempt);
  const hit = findIn(msg.to.session_id, msg.id);
  if (hit && !hit.msg.legacy && !hit.msg.injected_at) {
    hit.msg.injected_at = now();
    hit.msg.transport = "tmux";
    writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
  }
  msg.notify = { channel: "tmux" };
  return { ok: true, msg };
}

/** P3：webhook transport（独立消息服务/网关）。2xx 才算注入成功；失败只记录不重试。 */
function tryWebhook(msg: MessageV2, url: string): MessageV2 {
  const attempt = (msg.attempts || 0) + 1;
  trace.fact({ event: "inject.attempted", msg_id: msg.id, thread_id: msg.thread_id, transport: "webhook", attempt });
  try {
    const res = spawnSync("curl", ["-sS", "-m", "8", "--connect-timeout", "3", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", url,
      "-H", "content-type: application/json", "-d", JSON.stringify({ id: msg.id, thread: msg.thread_id, from: msg.from.session_id, to: msg.to.session_id, subject: msg.subject, kind: msg.kind })],
      { encoding: "utf8" });
    const code = Number((res.stdout || "").trim());
    if (res.status === 0 && code >= 200 && code < 300) {
      trace.fact({ event: "inject.verified", msg_id: msg.id, thread_id: msg.thread_id, transport: "webhook", attempt });
      recordAttempt(msg, attempt);
      msg.notify = { channel: "webhook" };
      return msg;
    }
    trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "webhook", attempt, error_code: `E_WEBHOOK_${code || res.status}` });
    recordAttempt(msg, attempt, `E_WEBHOOK`);
    msg.notify = { channel: "mailbox-only", reason: `E_WEBHOOK_${code || res.status}` };
    return msg;
  } catch (e: any) {
    trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "webhook", attempt, error_code: "E_WEBHOOK" });
    recordAttempt(msg, attempt, "E_WEBHOOK");
    msg.notify = { channel: "mailbox-only", reason: "E_WEBHOOK" };
    return msg;
  }
}

/** 第 4 通道：opencode 后台 server 的 session prompt API（一次同步 spawn，100–300ms）。
 *  `resume` 由「显式覆盖 > `--requires-reply` > kind 规则」决定（`decideWake`）：
 *  question/handoff/reply 唤醒，notify 只入队（delivery=queue，不中途打断）；`--requires-reply` 也能唤醒但保留原 kind。
 *  入队超窗未消费时由 retryDue 自动 promote（`promoted_at` / wake_by=promote）。
 *  重投沿用原消息 kind / requires_reply，不因重试被降级成排队。
 *  失败（无 server / 404 / 409 / 超时 / 输出不可信）一律回退 mailbox-only 并记 `inject.failed(E_API_*)`，
 *  与 webhook 通道的行为一致：**绝不阻断 send**。 */
function tryOpencodeApi(msg: MessageV2, rec: SessionRecord | null, decision?: { wake: boolean; by: WakeBy }): MessageV2 {
  const attempt = (msg.attempts || 0) + 1;
  const d = decision ?? wakeDecisionFor(msg);
  const { wake, by: wakeBy } = d;
  // promote 原地改 inbox 项（opencode 2.7）：这条之前以 queue 进过 opencode inbox（message_id 即
  // session_inbox item id）→ 用 PATCH delivery=steer 唤醒同一个 item。不再另发第二条 prompt steer
  // （那条 queue 副本还在 inbox 里，之后会在 next input boundary 再物化一次 → 同一消息处理两遍）。
  const queuedInboxId = msg.api_delivery?.delivery === "queue" ? msg.api_delivery?.message_id : undefined;
  if (wake && msg.promoted_at && queuedInboxId) {
    trace.fact({ event: "inject.attempted", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api", attempt, resume: wake });
    const pr = promoteInboxViaApi(msg.to.session_id, queuedInboxId);
    if (pr.ok) {
      trace.fact({ event: "inject.verified", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api", attempt, resume: wake });
      recordAttempt(msg, attempt);
      const at = now();
      const apply = (x: MessageV2) => {
        if (!x.injected_at) { x.injected_at = at; x.transport = "opencode-api"; }
        x.api_queued_at = at;
        x.api_delivery = { resume: true, delivery: "steer", at, message_id: queuedInboxId, duration_ms: pr.duration_ms, wake_by: wakeBy };
        x.notify = { channel: "opencode-api", reason: "woken" };
      };
      const hit = findIn(msg.to.session_id, msg.id);
      if (hit && !hit.msg.legacy) { apply(hit.msg); writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n"); }
      apply(msg);
      try {
        const dir = join(root(), "deliver");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        appendFileSync(join(dir, `api-${msg.id}.log`), `${at} attempt=${attempt} transport=opencode-api resume=true(${wakeBy}) delivery=steer(patch-inbox) ok=true duration=${pr.duration_ms}ms\n`, { mode: 0o600 });
      } catch { /* 日志不反噬投递 */ }
      return msg;
    }
    appendRetryLog(msg.id, `promote inbox-patch failed code=${pr.code} → fallback prompt-steer`);
  }
  trace.fact({ event: "inject.attempted", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api", attempt, resume: wake });
  const r = deliverViaApi(msg, { wake });
  logApiDelivery(msg, attempt, r, wake, wakeBy);
  if (r.ok) {
    trace.fact({ event: "inject.verified", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api", attempt, resume: wake });
    recordAttempt(msg, attempt);
    const at = now();
    const hit = findIn(msg.to.session_id, msg.id);
    if (hit && !hit.msg.legacy) {
      if (!hit.msg.injected_at) { hit.msg.injected_at = at; hit.msg.transport = "opencode-api"; }
      hit.msg.api_queued_at = at;
      hit.msg.api_delivery = { resume: wake, delivery: r.delivery, at, message_id: r.message_id, duration_ms: r.duration_ms, wake_by: wakeBy };
      writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
    }
    msg.api_queued_at = at;
    msg.api_delivery = { resume: wake, delivery: r.delivery, at, message_id: r.message_id, duration_ms: r.duration_ms, wake_by: wakeBy };
    msg.notify = { channel: "opencode-api", reason: wake ? "woken" : "queued" };
    // notify 只入队 → 起一个准点 promote 定时（不再等 msg-upkeep 的 300s 节拍）
    if (!wake && msg.wake !== false && !msg.promoted_at) spawnPromoteSoon(msg);
    return msg;
  }
  const code = r.code || "E_API_EXIT";
  trace.fact({ event: "inject.failed", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api", attempt, error_code: code, resume: wake });
  recordAttempt(msg, attempt, code);
  msg.notify = { channel: "mailbox-only", reason: code };
  // 需要唤醒 + 对方忙：立刻起一个 detached 短重试（15s→30s→60s），别让人等 `dia job` 的 300s 粒度。
  // notify（wake=false）忙时不拉任何进程（只告知的消息没有「尽快叫醒」的必要，保持安静）。
  if (code === "E_API_BUSY" && wake) spawnRetrySoon(msg);
  return msg;
}

/**
 * 投递日志（两个读者，别混）：
 *  · `collab/deliver/api-<msgid>.log`：给人读，与 ACP 的 `acp-auto-<id>.log` 同构（逐次尝试一行）；
 *  · `collab/log/deliver-YYYYMMDD.jsonl`：给机器汇总，**按天分文件**（天然滚动，无需自己算大小）。
 *     TODO: 更长期的体积轮转（按月归档/压缩）暂不实现——按天分文件已把单文件量压到一天。
 * 只记投递元信息（resume / 错误码 / 耗时 / 指针字节数），**永不含正文**；写失败静默。
 */
function logApiDelivery(
  msg: MessageV2, attempt: number, r: ReturnType<typeof deliverViaApi>,
  wake: boolean, wakeBy: WakeBy,
): void {
  const at = now();
  const resume = r.resume ?? wake;
  const delivery = r.delivery ?? (resume ? "steer" : "queue");
  const line = `${at} attempt=${attempt} transport=opencode-api resume=${resume}(${wakeBy}) delivery=${delivery}`
    + ` ok=${r.ok}${r.code ? ` code=${r.code}` : ""}`
    + `${r.duration_ms !== undefined ? ` duration=${r.duration_ms}ms` : ""}`
    + `${r.text_bytes !== undefined ? ` text=${r.text_bytes}B` : ""}`;
  try {
    const dir = join(root(), "deliver");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, `api-${msg.id}.log`), line + "\n", { mode: 0o600 });
  } catch { /* 日志不能反过来阻断投递 */ }
  try {
    const dir = join(root(), "log");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, `deliver-${at.slice(0, 10).replace(/-/g, "")}.jsonl`), JSON.stringify({
      ts: at, msg_id: msg.id, to: msg.to.session_id, kind: msg.kind,
      channel: r.ok ? "opencode-api" : "mailbox-only", attempt,
      resume, delivery, wake_by: wakeBy, ok: r.ok, code: r.code,
      duration_ms: r.duration_ms, text_bytes: r.text_bytes,
    }) + "\n", { mode: 0o600 });
  } catch { /* 同上 */ }
}

// ── 短重试（retry-soon）────────────────────────────────────────────────────────
// 为什么有它：`E_API_BUSY` 之后只靠 `dia job`（300s 粒度）时，question/handoff 最坏要等数分钟才把人叫醒。
// 形态照抄 startAcpNotify：detached 子进程 + 日志 `collab/deliver/api-retry-<id>.log`；
// 单条消息一把锁 `collab/deliver/retry-<id>.lock`（防 dia job 与 send 同时拉起两份）。
// **只对需要唤醒的消息生效**（notify 忙时保持安静，不拉任何进程）。

function retryLockPath(id: string): string { return join(root(), "deliver", `retry-${id}.lock`); }

/** 陈旧判定：有 pid 且进程活着 → 不算陈旧；进程已死 → 立即回收；无 pid 的老文件 → 超过 TTL 判陈旧。 */
function retryLockStale(path: string): boolean {
  try {
    const info = (() => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } })();
    if (info?.pid) { try { process.kill(info.pid, 0); return false; } catch { return true; } }
    return Date.now() - statSync(path).mtimeMs > RETRY_SOON_TTL_MS + 30_000;
  } catch { return true; }
}

function retryLockHeld(id: string): boolean {
  const path = retryLockPath(id);
  return existsSync(path) && !retryLockStale(path);
}

/** 占锁（O_EXCL）：拿不到就说明已有 retry-soon 在跑这条消息。 */
function acquireRetryLock(id: string): boolean {
  const path = retryLockPath(id);
  ensureDir(dirname(path));
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 });
      return true;
    } catch (e: any) {
      if (e?.code !== "EEXIST") return false;
      if (!retryLockStale(path)) return false;
      try { rmSync(path, { force: true }); } catch { /* ignore */ }
    }
  }
  return false;
}

function releaseRetryLock(id: string): void {
  const path = retryLockPath(id);
  try {
    const info = (() => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } })();
    if (info?.pid && info.pid !== process.pid) return; // 不是我的锁（被回收过），别乱删
  } catch { /* 文件已不在 */ }
  try { rmSync(path, { force: true }); } catch { /* ignore */ }
}

/** 投递互斥（`deliver-<id>.lock`）：**真正投递**前拿锁，job 与短重试共用（P2）。
 *  为什么单独一把：retry 锁只保证「一份 short-retry 在跑」，管不住 `dia job` 的 `retryDue()`
 *  同时投同一条消息 —— 那会 2 次 `inject.verified`、接收方跑两轮、烧两份 token。
 *  拿不到就跳过（不排队等）：这条消息会有下一次机会（下一轮 job / 下一轮 short-retry）。 */
const DELIVERY_CLAIM_STALE_MS = 600_000;

function deliveryClaimPath(id: string): string { return join(root(), "deliver", `deliver-${id}.lock`); }

function deliveryClaimStale(path: string): boolean {
  try {
    const info = (() => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } })();
    if (info?.pid) { try { process.kill(info.pid, 0); return false; } catch { return true; } }
    return Date.now() - statSync(path).mtimeMs > DELIVERY_CLAIM_STALE_MS;
  } catch { return true; }
}

/** 在投递互斥里跑 fn；拿不到锁返回 `{ok:false}`（调用方跳过，不抛）。 */
export function withDeliveryClaim<T>(id: string, fn: () => T): { ok: true; value: T } | { ok: false } {
  const path = deliveryClaimPath(id);
  ensureDir(dirname(path));
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 });
  } catch (e: any) {
    if (e?.code !== "EEXIST") return { ok: false };
    if (!deliveryClaimStale(path)) return { ok: false };
    try { rmSync(path, { force: true }); } catch { /* ignore */ }
    try { writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 }); }
    catch { return { ok: false }; }
  }
  try {
    return { ok: true, value: fn() };
  } finally {
    try {
      const info = (() => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } })();
      if (!info?.pid || info.pid === process.pid) rmSync(path, { force: true });
    } catch { /* ignore */ }
  }
}

function retrySoonSchedule(): number[] {
  const raw = String(process.env.DIA_MSG_RETRY_SOON_SCHEDULE || "").trim();
  if (!raw) return RETRY_SOON_DELAYS_MS;
  const xs = raw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 0);
  return xs.length ? xs : RETRY_SOON_DELAYS_MS;
}

function retrySoonTtl(): number {
  const n = Number(process.env.DIA_MSG_RETRY_SOON_TTL_MS || "");
  return Number.isFinite(n) && n > 0 ? n : RETRY_SOON_TTL_MS;
}

function retrySoonMaxAttempts(): number {
  const n = Number(process.env.DIA_MSG_RETRY_MAX_ATTEMPTS || "");
  return Number.isFinite(n) && n > 0 ? n : RETRY_SOON_MAX_ATTEMPTS;
}

function appendRetryLog(id: string, line: string): void {
  try {
    const dir = join(root(), "deliver");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, `api-retry-${id}.log`), `${now()} ${line}\n`, { mode: 0o600 });
  } catch { /* 日志不能反过来阻断投递 */ }
}

const sleepAsync = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const jitter = (ms: number): number => Math.round(ms * (0.8 + Math.random() * 0.4));

/** 起一个 detached 短重试进程；返回是否真的拉起了（用于测试断言「notify 忙时 0 次 spawn」）。 */
export function spawnRetrySoon(msg: MessageV2): boolean {
  const hit = findIn(msg.to.session_id, msg.id);
  const cur = hit?.msg ?? msg;
  if (cur.injected_at) return false;
  if ((cur.attempts || 0) >= retrySoonMaxAttempts()) {
    appendRetryLog(msg.id, `retry-soon skipped reason=attempt-cap attempts=${cur.attempts || 0} max=${retrySoonMaxAttempts()}`);
    return false;
  }
  if (retryLockHeld(msg.id)) return false; // 已有一份在跑
  let fd: number | undefined;
  try {
    const logPath = join(root(), "deliver", `api-retry-${msg.id}.log`);
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    fd = openSync(logPath, "a", 0o600);
    const child = spawn(process.execPath, [process.argv[1], "msg", RETRY_SOON_ENTRY, msg.id], {
      detached: true, stdio: ["ignore", fd, fd], cwd: process.cwd(), env: { ...process.env },
    });
    child.unref();
  } catch (e: any) {
    appendRetryLog(msg.id, `retry-soon spawn failed error=${String(e?.code || e).slice(0, 60)}`);
    return false;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
  trace.fact({
    event: "inject.retry_soon", msg_id: msg.id, thread_id: msg.thread_id, transport: "opencode-api",
    attempt: (cur.attempts || 0), note: `scheduled delays_ms=${retrySoonSchedule().join(",")} max_attempts=${retrySoonMaxAttempts()} ttl_ms=${retrySoonTtl()}`,
  });
  appendRetryLog(msg.id, `retry-soon scheduled delays_ms=${retrySoonSchedule().join(",")} ttl_ms=${retrySoonTtl()}`);
  return true;
}

/** `dia msg retry-soon <id>` 的实现：按 schedule 逐轮重投，成功即写 `inject.verified`/`injected_at` 并退出。
 *  用尽/超 TTL 时**什么都不改**：消息上仍有 `next_retry_at`，交回 `dia job` 的常规重试（不搞第二套重试状态机）。
 *  返回结果供子进程 exit code 用（0=投递成功）。 */
export async function retrySoon(
  id: string,
  opts: { schedule?: number[]; ttlMs?: number } = {},
): Promise<{ ok: boolean; attempts: number; reason?: string }> {
  const hit = findAny(id);
  if (!hit) return { ok: false, attempts: 0, reason: "E_NOT_FOUND" };
  const sid = hit.msg.to.session_id;
  if (hit.msg.injected_at) return { ok: true, attempts: hit.msg.attempts || 0, reason: "already-injected" };
  if (!acquireRetryLock(id)) {
    appendRetryLog(id, "retry-soon skipped reason=lock-held");
    return { ok: false, attempts: hit.msg.attempts || 0, reason: "E_LOCKED" };
  }
  const schedule = opts.schedule ?? retrySoonSchedule();
  const ttl = opts.ttlMs ?? retrySoonTtl();
  const cap = retrySoonMaxAttempts();
  const started = Date.now();
  let attempts = hit.msg.attempts || 0;
  appendRetryLog(id, `retry-soon start attempts=${attempts} schedule_ms=${schedule.join(",")} ttl_ms=${ttl} max_attempts=${cap}`);
  try {
    for (let round = 1; round <= schedule.length; round++) {
      const elapsed = Date.now() - started;
      if (elapsed > ttl) { appendRetryLog(id, `retry-soon stop reason=ttl elapsed=${elapsed}ms`); return { ok: false, attempts, reason: "E_TTL" }; }
      if (attempts >= cap) { appendRetryLog(id, `retry-soon stop reason=attempt-cap attempts=${attempts}`); return { ok: false, attempts, reason: "E_ATTEMPT_CAP" }; }
      const delay = jitter(schedule[round - 1]);
      await sleepAsync(delay);
      // 睡醒后再确认一次：这段时间里可能已被 dia job / 人工 deliver 投出去了（P2：别投第二次）
      const fresh = findIn(sid, id)?.msg;
      if (!fresh) { appendRetryLog(id, "retry-soon stop reason=gone"); return { ok: false, attempts, reason: "E_GONE" }; }
      if (fresh.injected_at) {
        appendRetryLog(id, `retry-soon stop reason=already-injected attempts=${fresh.attempts || 0}`);
        return { ok: true, attempts: fresh.attempts || attempts, reason: "already-injected" };
      }
      let r: { ok: boolean; channel: string; reason?: string };
      const claimed = withDeliveryClaim(id, () => {
        try { return deliverApi(sid, id, {}); }
        catch (e: any) { return { id, session: sid, ok: false, channel: "mailbox-only", reason: String(e?.message || e).slice(0, 80) }; }
      });
      if (!claimed.ok) {
        appendRetryLog(id, "retry-soon round skipped reason=delivery-claim（另一条投递路径正在投）");
        continue;
      }
      r = claimed.value;
      attempts = findIn(sid, id)?.msg.attempts ?? attempts + 1;
      appendRetryLog(id, `retry-soon round=${round} delay_ms=${delay} attempts=${attempts} ok=${r.ok} channel=${r.channel}${r.reason ? ` reason=${r.reason}` : ""}`);
      trace.fact({
        event: "inject.retry_soon", msg_id: id, thread_id: hit.msg.thread_id, transport: "opencode-api",
        attempt: attempts, ...(r.ok ? {} : { error_code: r.reason || "E_RETRY_FAILED" }),
        note: `round=${round} delay_ms=${delay} ok=${r.ok} channel=${r.channel}${r.reason ? ` reason=${r.reason}` : ""}`,
      });
      if (r.ok) return { ok: true, attempts };
    }
    appendRetryLog(id, `retry-soon exhausted attempts=${attempts}（交回 dia job 常规重试）`);
    return { ok: false, attempts, reason: "E_EXHAUSTED" };
  } finally {
    releaseRetryLock(id);
  }
}

// ── promote-soon（notify 入队后准点唤醒）──────────────────────────────────────
// 以前 promote 只在 `msg-upkeep` 的 300s 节拍里跑：入队后 5min 窗口 + 最多 5min 节拍等待 → 实测
// dws-hub 通知「创建 → 会话可见」median 8.8min / p90 10.8min。现在入队成功即起 detached 定时，
// 到 promoteWindowMs() 准点把这条消息唤醒；msg-upkeep 仍兜底（进程死/睡眠醒来后补跑）。

/** 起一个 detached promote 定时；返回是否真的拉起（测试 kill-switch：DIA_MSG_PROMOTE_SOON=off）。 */
export function spawnPromoteSoon(msg: MessageV2): boolean {
  if (process.env.DIA_MSG_PROMOTE_SOON === "off") return false;
  // 测试里不拉真子进程（会睡 60s 且与用例的 rewrite 抢跑）；要用 DIA_MSG_PROMOTE_SOON=on 显式打开。
  if (process.env.NODE_ENV === "test" && process.env.DIA_MSG_PROMOTE_SOON !== "on") return false;
  const hit = findIn(msg.to.session_id, msg.id);
  const cur = hit?.msg ?? msg;
  if (!cur.injected_at || cur.promoted_at) return false;
  if (cur.wake === false) return false;                 // 显式 --no-wake：尊重「别叫醒」
  if (wakeDecisionFor(cur).wake) return false;          // 已是唤醒类，无需延迟 promote
  try {
    const logPath = join(root(), "deliver", `api-promote-${msg.id}.log`);
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    const fd = openSync(logPath, "a", 0o600);
    try {
      const child = spawn(process.execPath, [process.argv[1], "msg", PROMOTE_SOON_ENTRY, msg.id], {
        detached: true, stdio: ["ignore", fd, fd], cwd: process.cwd(), env: { ...process.env },
      });
      child.unref();
    } finally { try { closeSync(fd); } catch { /* ignore */ } }
  } catch (e: any) {
    appendRetryLog(msg.id, `promote-soon spawn failed error=${String(e?.code || e).slice(0, 60)}`);
    return false;
  }
  appendRetryLog(msg.id, `promote-soon scheduled after_ms=${promoteWindowMs()}`);
  return true;
}

/** `dia msg promote-soon <id>` 的实现：睡到 promote 窗口到期，若仍未被消费就 promote（唤醒一次）。
 *  与 retryDue 的 promote 分支同一口径：写 promoted_at → notify(wake_by=promote)。
 *  已消费 / 已 promote / 不存在 → 直接退出（幂等，不重复投）。 */
export async function promoteSoon(id: string, opts: { afterMs?: number } = {}): Promise<{ ok: boolean; reason?: string }> {
  const hit = findAny(id);
  if (!hit) return { ok: false, reason: "E_NOT_FOUND" };
  const sid = hit.msg.to.session_id;
  const injectedAt = Date.parse(hit.msg.injected_at || "");
  const windowMs = opts.afterMs ?? promoteWindowMs();
  const wait = Number.isFinite(injectedAt) ? Math.max(0, injectedAt + windowMs - Date.now()) : 0;
  await sleepAsync(wait);
  const fresh = findIn(sid, id)?.msg;
  if (!fresh) return { ok: false, reason: "E_GONE" };
  if (fresh.promoted_at) return { ok: true, reason: "already-promoted" };
  if (fresh.delivered_at || fresh.exposed_at || fresh.acked_at) return { ok: true, reason: "already-consumed" };
  if (fresh.wake === false) return { ok: false, reason: "E_NO_WAKE" };
  if (wakeDecisionFor(fresh).wake) return { ok: true, reason: "already-wake" };
  const created = Date.parse(fresh.created_at);
  const ttlMs = Number(process.env.DIA_MSG_TTL_MS || 4 * 3600_000);
  if (Number.isFinite(created) && Date.now() - created > ttlMs) return { ok: false, reason: "E_TTL" };
  const at = now();
  mutate(sid, id, (x) => { x.promoted_at = at; });
  const target = { ...fresh, promoted_at: at } as MessageV2;
  appendRetryLog(id, `promote-soon wake=true（入队 ${Math.round((Date.now() - (Number.isFinite(injectedAt) ? injectedAt : Date.now())) / 1000)}s 超窗）`);
  const claimed = withDeliveryClaim(id, () => notify(target));
  if (!claimed.ok) return { ok: false, reason: "E_CLAIMED" };
  return { ok: claimed.value.notify?.channel === "opencode-api", reason: claimed.value.notify?.reason };
}

/** CLI `dia msg deliver --transport opencode-api`：手动重投一次，返回结果供 exit code 用。
 *  `--wake` / `--no-wake` 是本次调用的显式覆盖；都不给则沿用消息上的覆盖，再不行按 kind 自动。 */
export function deliverApi(
  sessionId: string,
  id: string,
  opts: { wake?: boolean } = {},
): { id: string; session: string; ok: boolean; channel: string; reason?: string } {
  const sid = normalizeSessionId(sessionId);
  const hit = findIn(sid, id);
  if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
  const rec = readSession(sid);
  const el = apiEligible(rec ?? { session_id: sid }, apiChannelMode());   // 无登记记录也能按 ses_* id 试 API
  if (!el.ok) {
    const code: ApiFailureCode = el.reason || "E_NO_CHANNEL";
    const attempt = (hit.msg.attempts || 0) + 1;
    const d = opts.wake !== undefined
      ? decideWake(hit.msg.kind, { override: opts.wake, requiresReply: hit.msg.requires_reply === true })
      : wakeDecisionFor(hit.msg);
    logApiDelivery(hit.msg, attempt, { ok: false, code }, d.wake, d.by);
    trace.fact({ event: "inject.failed", msg_id: id, thread_id: hit.msg.thread_id, transport: "opencode-api", attempt, error_code: code });
    return { id, session: sid, ok: false, channel: "mailbox-only", reason: code };
  }
  // 手动重投 = 明确要求再推一次；去重只认 injected_at（送达事实不回滚），api_queued_at 仅可观测、不参与短路
  const m = { ...hit.msg } as MessageV2;
  if (opts.wake !== undefined) m.wake = opts.wake;
  const out = tryOpencodeApi(m, rec, wakeDecisionFor(m));
  return { id, session: sid, ok: out.notify?.channel === "opencode-api", channel: out.notify?.channel || "mailbox-only", reason: out.notify?.reason };
}

export function inbox(sessionId: string, opts: InboxOptions = {}): MessageV2[] {
  const id = normalizeSessionId(sessionId);
  let rows = readAll(id).map((x) => x.msg);
  if (!opts.includeArchived) rows = rows.filter((m) => !m.archived_at);
  if (!opts.includeFyi) rows = rows.filter((m) => !(m.state === "escalated" && m.kind === "notify"));
  if (opts.unread) rows = rows.filter((m) => m.state === "pending" || m.state === "delivered");
  else if (!opts.all) {
    // v2：OPEN（含 escalated）默认可见；acked 需要 --include-acked（认领后不必每次重读全文）
    rows = rows.filter((m) => sem.isOpen(m) && (opts.includeAcked || m.state !== "acked"));
  }
  if (opts.classes?.length) rows = rows.filter((m) => opts.classes!.includes(m.class_snapshot ?? 2));
  if (opts.sort === "priority") {
    const ms = (m: MessageV2) => { const t = Date.parse(m.created_at); return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t; };
    rows = rows.slice().sort((a, b) =>
      (a.class_snapshot ?? 2) - (b.class_snapshot ?? 2) || ms(a) - ms(b) || a.id.localeCompare(b.id));
  }
  return opts.limit && opts.limit > 0 ? rows.slice(0, opts.limit) : rows;
}

export function get(sessionId: string, id: string): MessageV2 {
  const hit = findIn(sessionId, id) || findAny(id);
  if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
  return hit.msg;
}

export function show(id: string): MessageV2 {
  const hit = findAny(id);
  if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
  return hit.msg;
}

/** 事件名 → 时间线步骤（人话）。没登记的按原事件名显示，不吞事件。 */
const STEP_OF: Record<string, string> = {
  "send.accepted": "send.accepted",
  "send.failed": "send.failed",
  "inject.attempted": "inject.attempted",
  "inject.verified": "inject.verified",
  "inject.failed": "inject.failed",
  // 唤醒闸门跳过的通道（skip_reason=kind）与短重试的调度/每轮结果：让「为什么没走 tmux」可解释
  "inject.skipped": "inject.skipped",
  "inject.exhausted": "inject.exhausted",
  "inject.retry_soon": "inject.retry_soon",
  "read.observed": "delivered",
  "context.exposed": "exposed",
  acked: "acked",
  replied: "replied",
  closed: "closed",
  escalated: "escalated",
  burned: "burned",
  "deliver.uncertain": "deliver.uncertain",
};

export interface StatusRow { ts: string; step: string; detail?: string }

export interface MessageStatus {
  id: string;
  state: State;
  kind: Kind;
  subject: string;
  /** 线程与位置（`续接` 关系靠它 + refs 看出来） */
  thread_id: string;
  seq: number;
  /** 消息 refs（如续接时的 `continued_from`）——原样给出，便于串起被续的原线程 */
  refs?: Record<string, string>;
  /** 若这是「满 3 次后新开」的续接消息：原 thread id（= refs.continued_from 的便捷副本） */
  continued_from?: string;
  from: string;
  to: string;
  /** 当前在用/上次尝试的通道（已注入 → msg.transport；否则取最后一次带 transport 的事件；都没有 = mailbox） */
  channel: string;
  attempts: number;
  next_retry_at?: string;
  /** 投递已放弃（次数预算 / TTL 用尽）；`exhausted_reason` 说明是哪条路径 */
  exhausted: boolean;
  exhausted_reason?: string;
  last_error?: string;
  created_at: string;
  injected_at?: string;
  /** 下次/本次投递的唤醒决定（仅 opencode-api 通道尝试过时才有值）：true 唤醒，false 只入队；
   *  `null` = 该通道从未尝试（如 mailbox-only / tmux），别误读成「按 kind 决定不唤醒」 */
  resume: boolean | null;
  wake_by: WakeBy | null;
  timeline: StatusRow[];
}

/**
 * `dia msg status <id>`：一条消息的当前状态 + 时间线（**只读**，数据全部来自消息快照与既有事件流）。
 * 时间线是「真实事件的顺序」，缺的步骤直接跳过（不补零值、不猜时刻）。
 */
export function status(id: string): MessageStatus {
  const hit = findAny(id);
  if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
  const m = hit.msg;
  const evs = msgEvents.forMessage(id).sort((a, b) => a.ts.localeCompare(b.ts));
  const timeline: StatusRow[] = [{ ts: m.created_at, step: "created" }];
  for (const e of evs) {
    const detail = [
      e.transport ? `transport=${e.transport}` : "",
      e.attempt !== undefined ? `attempt=${e.attempt}` : "",
      e.resume !== undefined ? `resume=${e.resume}` : "",
      e.error_code ? `error=${e.error_code}` : "",
      e.skip_reason ? `skip_reason=${e.skip_reason}` : "",
      e.exhaust_reason ? `exhaust_reason=${e.exhaust_reason}` : "",
      e.ttl_ms !== undefined ? `ttl_ms=${e.ttl_ms}` : "",
      e.to_state ? `state=${e.to_state}` : "",
    ].filter(Boolean).join(" ");
    timeline.push({ ts: e.ts, step: STEP_OF[e.event] ?? e.event, ...(detail ? { detail } : {}) });
  }
  const lastInject = [...evs].reverse().find((e) => !!e.transport);
  // 唤醒决定只在「api 通道真的尝试过」时才有意义：mailbox-only / tmux 消息显示 `-`，
  // 否则会被误读成「按 kind 决定不唤醒」。
  const apiTried = !!m.api_delivery || evs.some((e) => e.transport === "opencode-api");
  const d = wakeDecisionFor(m);
  // promote 落盘后即使这次投递失败（api_delivery 还是旧的 kind 记录），顶层也应显示 promote 的唤醒意图
  const effective = m.promoted_at && m.wake !== false;
  return {
    id: m.id,
    state: m.state,
    kind: m.kind,
    subject: m.subject,
    thread_id: m.thread_id,
    seq: m.seq,
    refs: m.refs,
    continued_from: m.refs?.continued_from,
    from: m.from.session_id,
    to: m.to.session_id,
    channel: m.injected_at ? m.transport : (lastInject?.transport || "mailbox"),
    attempts: m.attempts || 0,
    next_retry_at: m.next_retry_at,
    exhausted: !!m.exhausted_at,
    exhausted_reason: m.exhausted_reason,
    last_error: m.last_error,
    created_at: m.created_at,
    injected_at: m.injected_at,
    resume: apiTried ? (effective ? d.wake : (m.api_delivery?.resume ?? d.wake)) : null,
    wake_by: apiTried ? (effective ? d.by : (m.api_delivery?.wake_by ?? d.by)) : null,
    timeline,
  };
}

/** 把正文落到 `~/.dia/collab/bodies/<id>.md`，返回可持久化的 ref（相对 collab 根）。 */
export function stashBody(id: string, body: string): string {
  const safe = String(id).replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 100) || newId("body");
  const ref = join("bodies", `${safe}.md`);
  ensureDir(bodiesDir());
  writeAtomic(join(root(), ref), body);
  return ref;
}

/** 读 body_ref；越界（不在 bodies/ 内）一律返回空串，防路径穿越。 */
export function readBodyRef(ref: string): string {
  const base = resolve(bodiesDir());
  const path = resolve(root(), ref);
  if (path !== base && !path.startsWith(base + sep)) return "";
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}

/** 读取消息正文：内联优先，其次 body_ref（迁移/大正文）。 */
export function bodyOf(m: MessageV2): string {
  if (m.body !== undefined) return m.body;
  if (m.body_ref) return readBodyRef(m.body_ref);
  return "";
}

/** 删掉 bodies/ 下的正文文件；越界 ref 一律不动（与 readBodyRef 同一道防线）。 */
function removeBodyRef(ref: string): void {
  const base = resolve(bodiesDir());
  const path = resolve(root(), ref);
  if (path === base || !path.startsWith(base + sep)) return;
  try { rmSync(path, { force: true }); } catch { /* 删不掉不影响焚正文主流程 */ }
}

/** 正文即焚（就地；调用方必须已持锁）：清 body / 删 body_ref 文件，只留指纹。
 *  **幂等**：已焚过直接返回 false（不覆盖首个 burned_at）。 */
function burnBodyInPlace(m: MessageV2, reason: BurnReason, at = now()): boolean {
  if (m.burned_at) return false;
  const had = m.body !== undefined || !!m.body_ref;
  const raw = m.body !== undefined ? m.body : (m.body_ref ? readBodyRef(m.body_ref) : "");
  if (had) {
    m.body_sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
    if (m.body_bytes === undefined) m.body_bytes = Buffer.byteLength(raw);
  }
  if (m.body_ref) { removeBodyRef(m.body_ref); delete m.body_ref; }
  if (m.body !== undefined) m.body = "";
  m.burned_at = at;
  m.burn_reason = reason;
  // 焚了就别再排队重投（正文已经没了，重投只会投个空壳）
  delete m.next_retry_at;
  return true;
}

/** 同步焚一条消息的正文（锁内读写）；返回 null 表示消息不存在/是只读旧消息。 */
function burnInbox(sessionId: string, id: string, reason: BurnReason): MessageV2 | null {
  const sid = normalizeSessionId(sessionId);
  return withLock(`msg-${sid}-${id}`, () => {
    const hit = findIn(sid, id);
    if (!hit || hit.msg.legacy) return null;
    if (!burnBodyInPlace(hit.msg, reason)) return hit.msg;
    writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
    trace.fact({ event: "burned", msg_id: id, thread_id: hit.msg.thread_id, actor: sid, to_state: hit.msg.state, error_code: reason });
    return hit.msg;
  });
}

/** 正文即焚（公开入口）：清 body，留 burned_at / burn_reason / body_sha256 / body_bytes。
 *  其余字段（subject/from/to/kind/thread/state）原样 —— 元数据可审计，正文不常驻。 */
export function burn(sessionId: string, id: string, reason: BurnReason = "acked"): MessageV2 {
  if (!BURN_REASONS.includes(reason)) throw new Error(`E_USAGE: reason 必须是 ${BURN_REASONS.join("|")}`);
  const sid = normalizeSessionId(sessionId);
  const found = findIn(sid, id);
  if (!found) throw new Error(`E_NOT_FOUND: ${id}`);
  if (found.msg.legacy) throw new Error(`E_LEGACY: ${id} 是迁移的旧消息，只读`);
  return burnInbox(sid, id, reason) ?? found.msg;
}

export interface BurnSweepResult {
  dry_run: boolean;
  scanned: number;
  candidates: { id: string; session: string; state: State; body_bytes?: number }[];
  burned: number;
  no_body: number;
  /** #296：升级了但**从未送达**（无 injected_at）而保留正文的条数（这些正文必须留给人看）。 */
  kept_undelivered: number;
}

/** 兜底批量焚：只收「已终态（acked/replied/closed/escalated）且还没焚」的消息。默认 dry-run 只报告。
 *  · escalated 也收：升级时就该焚（burn_reason=timeout），批量是给「上线前就 escalated 的历史消息」补焚；
 *  · 正常路径由 upkeep()/collab enable 自动跑（apply=true）；`dia msg burn --apply` 只是手动兜底。 */
export function burnTerminal(opts: { closedOnly?: boolean; apply?: boolean } = {}): BurnSweepResult {
  // v2：可焚正文的只有 closed（D1/D4）。acked/replied/escalated 一律保留正文。
  const want = new Set<State>(["closed"]);
  const res: BurnSweepResult = {
    dry_run: !opts.apply,
    scanned: 0,
    candidates: [],
    burned: 0,
    no_body: 0,
    kept_undelivered: 0,
  };
  for (const sid of allSessionsWithInbox()) {
    if (!SESSION_RE.test(sid)) continue;
    for (const { msg } of readAll(sid)) {
      if (msg.legacy) continue;
      res.scanned++;
      if (msg.burned_at || !want.has(msg.state)) continue;
      // #296（2026-12-04 实测 825 条）：escalateDue 给「从未送达」的消息留正文以便人工抢救，
      // 但本函数把 escalated 也算作可焚终态，直接绕过了那条守卫 —— 从未送达的正文必须保留。
      if (msg.state === "escalated" && !msg.injected_at) { res.kept_undelivered++; continue; }
      if (!(msg.body !== undefined && msg.body !== "") && !msg.body_ref) { res.no_body++; continue; }
      res.candidates.push({ id: msg.id, session: sid, state: msg.state, body_bytes: msg.body_bytes });
      // reason 按终态记：升级过的记 timeout（它就是超时升级来的），其余记它自己的终态
      if (opts.apply && burnInbox(sid, msg.id, terminalBurnReason(msg.state))) res.burned++;
    }
  }
  // 一次清扫一条汇总事件（不逐条刷屏）：便于事后回答「这批是谁清的」
  if (opts.apply && res.burned > 0) trace.sweep({ event: "burn.sweep", note: `scanned=${res.scanned} burned=${res.burned}` });
  return res;
}

/** 终态 → 焚因（escalated 记 timeout；其余记自身状态名）。 */
function terminalBurnReason(state: State): BurnReason {
  if (state === "escalated") return "timeout";
  if (state === "replied") return "replied";
  if (state === "closed") return "closed";
  return "acked";
}

/** 自动清扫（幂等）：焚终态未焚的正文。
 *  调用方：`upkeep()`（开头 + 结尾）、`dia collab enable`、`dia msg burn --apply`。
 *  事件由 burnTerminal 落（一次清扫一条，无事可做不落）。 */
export function sweepBurn(): { scanned: number; burned: number } {
  const r = burnTerminal({ apply: true });
  return { scanned: r.scanned, burned: r.burned };
}

function mutate(sessionId: string, id: string, fn: (m: MessageV2) => void): MessageV2 {
  const sid = normalizeSessionId(sessionId);
  return withLock(`msg-${sid}-${id}`, () => {
    const hit = findIn(sid, id);
    if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
    if (hit.msg.legacy) throw new Error(`E_LEGACY: ${id} 是迁移的旧消息，只读`);
    if (hit.msg.to.session_id !== sid) throw new Error(`E_RECIPIENT: ${id} 不属于 ${sid}`);
    fn(hit.msg);
    writeAtomic(hit.path, JSON.stringify(hit.msg, null, 1) + "\n");
    return hit.msg;
  });
}

function touchDelivered(m: MessageV2) {
  if (!m.delivered_at) { m.delivered_at = now(); m.first_touch_at = m.delivered_at; }
  if (m.state === "pending") m.state = "delivered";
}

export function markDelivered(sessionId: string, id: string): MessageV2 {
  return mutate(sessionId, id, (m) => { touchDelivered(m); });
}

/** 批量置 delivered：一次锁 + 一次读取，避免 `dia in` 的 O(N^2) 读放大 */
export function markDeliveredBatch(sessionId: string, ids: string[]): number {
  const sid = normalizeSessionId(sessionId);
  if (!ids.length) return 0;
  const want = new Set(ids);
  return withLock(`inbox-${sid}`, () => {
    const at = now();
    let n = 0;
    for (const f of listInboxFiles(sid)) {
      const msg = readJson<MessageV2>(f);
      if (!msg || !want.has(msg.id) || msg.legacy) continue;
      if (msg.delivered_at) continue;
      msg.delivered_at = at; msg.first_touch_at = at;
      if (msg.state === "pending") msg.state = "delivered";
      writeAtomic(f, JSON.stringify(msg, null, 1) + "\n");
      trace.fact({
        event: "read.observed", msg_id: msg.id, thread_id: msg.thread_id, actor: sid,
        from_state: "pending", to_state: "delivered",
        latency_ms: Math.max(0, Date.parse(at) - Date.parse(msg.created_at)),
      });
      n++;
    }
    return n;
  });
}

/** 模型侧回执（hook/宿主调用）：记录 exposed_at，不改 ack 状态 */
/**
 * 记「进入模型请求」（v2）。**幂等**：已写过 exposed_at 的消息不重写文件、不重复落事件。
 * **不写 delivered_at**（R6 实测旧实现会污染送达率；delivered 只代表 `dia in` 打印过）。
 */
export function markExposedOnly(sessionId: string, ids: string[], at?: string): number {
  const sid = normalizeSessionId(sessionId);
  const want = new Set(ids);
  return withLock(`inbox-${sid}`, () => {
    const stamp = at || now();
    let n = 0;
    for (const f of listInboxFiles(sid)) {
      const msg = readJson<MessageV2>(f);
      if (!msg || !want.has(msg.id) || msg.legacy) continue;
      if (msg.exposed_at) continue; // 幂等：不再重写、不重复事件
      msg.exposed_at = stamp;
      if (msg.state === "pending") msg.state = "delivered";
      writeAtomic(f, JSON.stringify(msg, null, 1) + "\n");
      trace.fact({ event: "context.exposed", msg_id: msg.id, thread_id: msg.thread_id, actor: sid, to_state: "exposed" });
      n += 1;
    }
    return n;
  });
}

/** 人工回执入口（`dia msg seen` / `dia in --expose`）：语义与扫描器相同（幂等、不写 delivered）。 */
export function markExposed(sessionId: string, ids: string[]): number {
  return markExposedOnly(sessionId, ids);
}

/** `dia out --reply-to` 补记：把原消息置 replied（避免 reply_rate 低估） */
export function markReplied(originalId: string, replyId: string): MessageV2 {
  const hit = findAny(originalId);
  if (!hit) throw new Error(`E_NOT_FOUND: ${originalId}`);
  const sid = hit.msg.to.session_id;
  return mutate(sid, originalId, (m) => {
    if (m.state === "replied" || m.state === "closed") return;
    touchDelivered(m);
    m.state = "replied";
    m.replied_at = now();
    m.reply_id = replyId;
  });
}

export function ack(sessionId: string, id: string): MessageV2 {
  // v2（D1）：ack = **认领**——正文保留、冻结升级时钟。只有 close 才焚正文。
  // 允许 escalated → acked（认领已升级的旧消息，这是「我接了，别催」的唯一动作）。
  const m = mutate(sessionId, id, (x) => {
    if (x.state === "acked") return;
    if (!["pending", "delivered", "escalated"].includes(x.state)) {
      throw new Error(`E_STATE: ${id} 是 ${x.state}，不能 ack`);
    }
    const fromEscalated = x.state === "escalated";
    touchDelivered(x);
    x.state = "acked";
    x.acked_at = now();
    x.ack_kind = "claim";
    trace.snapshot("ack", { id, to: "acked", delivered: !!x.delivered_at, exposed: !!x.exposed_at, from: fromEscalated ? "escalated" : undefined });
    trace.fact({
      event: "acked", msg_id: id, thread_id: x.thread_id,
      actor: normalizeSessionId(sessionId), to_state: "acked",
      note: fromEscalated ? "claimed_after_escalation" : undefined,
      latency_ms: Math.max(0, Date.now() - Date.parse(x.delivered_at || x.created_at)),
    });
  });
  // 逃生开关（0.4.0）：老脚本依赖「ack 即焚」时，DIA_MSG_ACK_BURN=1 恢复旧行为。
  if (process.env.DIA_MSG_ACK_BURN === "1") return burn(m.to.session_id, id, "acked");
  return m;
}

/** thread 往返上限（超过就拒绝继续 reply）。 */
export const MAX_THREAD_HOPS = 3;

/** `--new-thread` 的续接 refs：把新线程指回被续的原线程（`dia msg status` 靠它看出续接关系）。 */
export const CONTINUED_FROM_REF = "continued_from";

export function reply(
  sessionId: string,
  id: string,
  body: string,
  refs?: Record<string, string>,
  opts: { newThread?: boolean; wake?: boolean } = {},
): { reply: MessageV2; original: MessageV2 } {
  const idNorm = normalizeSessionId(sessionId);
  return withLock(`reply-${idNorm}-${id}`, () => {
    const hit = findIn(idNorm, id);
    if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
    const o = hit.msg;
    if (o.legacy) throw new Error(`E_LEGACY: ${id} 是迁移的旧消息，无法回复`);
    if (o.state === "replied" || o.state === "closed") throw new Error(`E_STATE: ${id} 已是 ${o.state}，不能重复回复`);
    // 满 3 次往返：默认**明确拒绝**（E_HOPS，CLI 走 exit 2 + 中文指引），`--new-thread` 才自动续一个新线程。
    // 注意：拒绝必须发生在 send 之前 —— 以前这里是裸 throw，CLI 侧没有专用退出码/指引，
    // 发送方会误以为已回复（#290）。
    const full = o.hops >= MAX_THREAD_HOPS;
    if (full && !opts.newThread) throw new Error(`E_HOPS: 同一 thread 已往返 ${MAX_THREAD_HOPS} 次，转人工（或 --new-thread 自动续）`);
    const maxHops = Math.max(o.hops, ...threadMessages(o.thread_id).map((m) => m.hops));
    const r = send({
      from: idNorm,
      to: o.from.session_id,
      kind: "reply",
      // 续接：新 subject 带原 thread id（便于人肉串起来），hops 归零（新线程重新计数）
      subject: full ? `续 ${o.thread_id} Re: ${o.subject}` : `Re: ${o.subject}`,
      body,
      refs: full
        ? { ...(o.refs || {}), ...(refs || {}), [CONTINUED_FROM_REF]: o.thread_id, continued_from_msg: o.id }
        : { ...(o.refs || {}), ...(refs || {}) },
      requiresReply: false,
      threadId: full ? undefined : o.thread_id,
      replyTo: o.id,
      hops: full ? 0 : maxHops + 1,
      wake: opts.wake,
    });
    const original = mutate(idNorm, id, (m) => {
      touchDelivered(m);
      m.state = "replied";
      m.replied_at = now();
      m.reply_id = r.id;
      trace.snapshot("reply", { id, reply_id: r.id, to: "replied", hops: r.hops, body_bytes: r.body_bytes });
      trace.fact({ event: "replied", msg_id: id, thread_id: m.thread_id, actor: idNorm, from_state: "acked", to_state: "replied", latency_ms: Math.max(0, Date.now() - Date.parse(m.created_at)) });
    });
    // v2（D4）：reply 不焚原消息正文——回复本身就是处理证据；只有 close 收尾才焚。
    return { reply: r, original: get(idNorm, id) };
  });
}

export function close(sessionId: string, id: string, reason: string): MessageV2 {
  const why = reason as CloseReason;
  if (!CLOSE_REASONS.includes(why)) throw new Error(`E_USAGE: --reason 必须是 ${CLOSE_REASONS.join("|")}`);
  const sid = normalizeSessionId(sessionId);
  try {
    return closeAsRecipient(sid, id, why);
  } catch (e: any) {
    if (!String(e?.message || "").startsWith("E_NOT_FOUND")) throw e;
  }
  // 发送方撤回：只能 dropped / duplicate / no-follow-on（done 代表处理完成，只有收件人有权说）
  const hit = findAny(id);
  if (!hit) throw new Error(`E_NOT_FOUND: ${id}`);
  if (hit.msg.legacy) throw new Error(`E_LEGACY: ${id} 是迁移的旧消息，只读`);
  if (hit.msg.from.session_id !== sid) throw new Error(`E_RECIPIENT: ${id} 不属于 ${sid}`);
  if (!["dropped", "duplicate", "no-follow-on"].includes(why)) throw new Error(`E_USAGE: 发送方只能 --reason dropped|duplicate|no-follow-on（done 由收件人执行）`);
  const closed = withLock(`msg-${sid}-${id}`, () => {
    const cur = readJson<MessageV2>(hit.path);
    if (!cur) throw new Error(`E_NOT_FOUND: ${id}`);
    if (cur.state === "closed") return cur;
    // from_state 必须是**改之前**的真实状态（先写 cur.state="closed" 再读会恒得 closed→closed）
    const fromState = cur.state;
    cur.state = "closed";
    cur.closure_reason = why;
    cur.closed_at = now();
    writeAtomic(hit.path, JSON.stringify(cur, null, 1) + "\n");
    trace.snapshot("close.sender", { id, reason: why, from: fromState, to: "closed" });
    trace.fact({ event: "closed", msg_id: id, thread_id: cur.thread_id, actor: sid, from_state: fromState, to_state: "closed", error_code: why });
    return cur;
  });
  // 正文即焚：关闭 = 这条到此为止，正文不再需要（同上，锁释放后再焚）。
  // ⚠️ 焚要用**收件人**的收件箱 id（消息文件在 to 那边），不是调用者（发送方）自己的 id。
  return burn(closed.to.session_id, id, "closed");
}

function closeAsRecipient(sessionId: string, id: string, why: CloseReason): MessageV2 {
  const closed = mutate(sessionId, id, (m) => {
    if (m.state === "closed") {
      if (m.closure_reason === why) return;
      throw new Error(`E_STATE: ${id} 已关闭（${m.closure_reason}），不能改成 ${why}`);
    }
    touchDelivered(m);
    const fromState = m.state;
    m.state = "closed";
    m.closure_reason = why;
    m.closed_at = now();
    trace.snapshot("close.recipient", { id, reason: why, from: fromState, to: "closed" });
    trace.fact({ event: "closed", msg_id: id, thread_id: m.thread_id, actor: normalizeSessionId(sessionId), from_state: fromState, to_state: "closed", error_code: why });
  });
  return burn(closed.to.session_id, id, "closed");
}

export interface StatsOptions {
  since?: string;
  now?: Date;
  by?: "session" | "pair" | "class";
}

const TERMINAL_STATES = sem.FINAL_STATES;

function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const i = Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1));
  return Math.round(a[i]);
}

function parseSince(v: string | undefined, now: Date): Date {
  if (!v) return new Date(now.getTime() - 7 * 86400000);
  const m = /^(\d+)([dhm])$/.exec(v.trim());
  if (m) return new Date(now.getTime() - Number(m[1]) * ({ d: 86400000, h: 3600000, m: 60000 }[m[2] as "d" | "h" | "m"]));
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`E_USAGE: 非法 --since ${v}`);
  return new Date(t);
}

const tsOf = (s?: string) => { if (!s) return null; const t = Date.parse(s); return Number.isNaN(t) ? null : t; };

/** 只读聚合：cohort 口径（按 created_at 入窗）+ backlog as-of（当前积压） */
/** 卡住的消息：非终态、从未被消费（无 delivered/exposed/acked）、且创建超过阈值。
 *  2026-12-04 事故：用户遇到「回执照像草稿」，但当时没有任何指标能回答「有多少条卡了多久」。
 *  `dia doctor` 的 `collab.stale` 与 `dia msg stale --check` 都走这里。 */
export function stalePending(opts: { now?: Date; olderThanMs?: number } = {}) {
  const nowMs = (opts.now ?? new Date()).getTime();
  const limit = opts.olderThanMs ?? Number(process.env.DIA_MSG_STALE_MS || 30 * 60_000);
  const rows = allMessages().filter((m) => {
    if (m.legacy || m.burned_at || m.exhausted_at || m.archived_at) return false;
    if (!sem.isOpen(m) || m.state === "acked") return false; // 认领过的进 claimedNotClosed
    if (sem.isConsumed(m)) return false;
    const t = tsOf(m.created_at);
    return t !== null && nowMs - t > limit;
  });
  const oldest = rows.reduce((acc, m) => Math.max(acc, nowMs - (tsOf(m.created_at) ?? nowMs)), 0);
  return {
    count: rows.length,
    oldest_age_ms: oldest,
    limit_ms: limit,
    ids: rows.slice(0, 10).map((m) => m.id),
  };
}

/** 认领了但一直没 close/reply 的消息（v2 新增指标：ack=认领之后最需要盯的集合）。 */
export function claimedNotClosed(opts: { now?: Date } = {}) {
  const nowMs = (opts.now ?? new Date()).getTime();
  const rows = allMessages().filter((m) => m.state === "acked" && !m.replied_at && !m.closed_at && !m.archived_at);
  const oldest = rows.reduce((acc, m) => {
    const t = m.acked_at ? Date.parse(m.acked_at) : NaN;
    return Number.isNaN(t) ? acc : Math.max(acc, nowMs - t);
  }, 0);
  return { count: rows.length, oldest_age_ms: oldest, ids: rows.slice(0, 10).map((m) => m.id) };
}

export function messageStats(opts: StatsOptions = {}) {
  const now = opts.now ?? new Date();
  const since = parseSince(opts.since, now);
  const sinceMs = since.getTime(), nowMs = now.getTime();
  const all = allMessages();
  const liveSessions = new Set(readdirSyncSafe(sessionsDir(), ".json").map((f) => f.replace(/\.json$/, "")));

  const rows = all.filter((m) => !m.legacy && m.from.session_id !== m.to.session_id);
  const cohort = rows.filter((m) => {
    const t = tsOf(m.created_at);
    if (t === null || t < sinceMs || t > nowMs) return false;
    if (m.state === "closed" && m.closure_reason === "duplicate") return false;
    return true;
  });

  const lag = (a?: string, b?: string) => { const x = tsOf(a), y = tsOf(b); return x === null || y === null ? null : y - x; };
  const deliverLags = cohort.map((m) => lag(m.created_at, m.delivered_at)).filter((x): x is number => x !== null && x >= 0);
  const replyTargets = cohort.filter((m) => m.requires_reply && m.kind !== "reply");
  const replyLags = replyTargets.map((m) => lag(m.created_at, m.replied_at)).filter((x): x is number => x !== null && x >= 0);
  const ackTargets = cohort.filter((m) => m.requires_reply || m.kind === "handoff");
  const backlogs = rows.filter((m) => !TERMINAL_STATES.has(m.state));

  const byKey = (m: MessageV2) => opts.by === "pair" ? `${m.from.session_id}→${m.to.session_id}` : opts.by === "class" ? `P${m.class_snapshot ?? 2}` : m.to.session_id;
  const groups: Record<string, any> = {};
  for (const m of cohort) {
    const k = byKey(m);
    const g = groups[k] ?? (groups[k] = { key: k, total: 0, delivered: 0, exposed: 0, acked: 0, replied: 0, reply_n: 0, reply_lags: [] as number[] });
    g.total++;
    if (m.delivered_at) g.delivered++;
    if (m.exposed_at) g.exposed++;
    if (m.acked_at) g.acked++;
    if (m.replied_at) { g.replied++; const l = lag(m.created_at, m.replied_at); if (l !== null && l >= 0) { g.reply_n++; g.reply_lags.push(l); } }
  }

  return {
    schema: 1,
    as_of: new Date(nowMs).toISOString(),
    since: since.toISOString(),
    cohort: {
      total: cohort.length,
      deliver_lag_ms: { n: deliverLags.length, median: percentile(deliverLags, 50), p90: percentile(deliverLags, 90) },
      delivered_rate: cohort.length ? round(cohort.filter((m) => m.delivered_at).length / cohort.length) : null,
      exposed_rate: cohort.length ? round(cohort.filter((m) => m.exposed_at).length / cohort.length) : null,
      ack_rate: ackTargets.length ? round(ackTargets.filter((m) => m.acked_at).length / ackTargets.length) : null,
      reply_rate: replyTargets.length ? round(replyTargets.filter((m) => m.replied_at).length / replyTargets.length) : null,
      reply_latency_ms: { n: replyLags.length, median: percentile(replyLags, 50), p90: percentile(replyLags, 90), censored: replyTargets.length - replyLags.length },
    },
    backlog: {
      count: backlogs.length,
      oldest_age_ms: backlogs.length ? nowMs - Math.min(...backlogs.map((m) => tsOf(m.created_at) ?? nowMs)) : 0,
      orphan: backlogs.filter((m) => !liveSessions.has(m.to.session_id)).length,
      by_class: countBy(backlogs, (m) => `P${m.class_snapshot ?? 2}`),
    },
    groups: Object.values(groups).map((g: any) => ({ ...g, reply_lags: undefined, reply_latency_ms: percentile(g.reply_lags, 50) })),
    notes: ["reply_latency 仅统计已回复样本（右删失见 censored）", "delivered = dia in 成功输出；exposed = 宿主回执（--expose）"],
  };
}

function round(x: number): number { return Math.round(x * 1000) / 1000; }
function countBy<T>(xs: T[], k: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) { const key = k(x); out[key] = (out[key] || 0) + 1; }
  return out;
}
function readdirSyncSafe(dir: string, suffix: string): string[] {
  try { return readdirSync(dir).filter((f) => f.endsWith(suffix)); } catch { return []; }
}

export function stats(sessionId: string): { total: number; unread: number; pending: number } {
  const rows = readAll(sessionId).map((x) => x.msg);
  return {
    total: rows.length,
    unread: rows.filter((m) => m.state === "pending" || m.state === "delivered").length,
    pending: rows.filter((m) => m.state === "pending").length,
  };
}

export const limits = { MAX_BODY, INLINE_BODY };

/** 超时升级：requires_reply 30min / 其它 4h；只改状态 + 事件，不发正文。 */
export function escalateDue(opts: { now?: Date; ackTtlMs?: number; ttlMs?: number; ackHoldMs?: number } = {}): { id: string; session: string; age_ms: number }[] {
  const nowMs = (opts.now ?? new Date()).getTime();
  const ackTtl = opts.ackTtlMs ?? Number(process.env.DIA_MSG_ACK_TTL_MS || 30 * 60_000);
  const ttl = opts.ttlMs ?? Number(process.env.DIA_MSG_TTL_MS || 4 * 3600_000);
  const out: { id: string; session: string; age_ms: number }[] = [];
  for (const rec of listSessions()) {
    const sid = rec.session_id;
    for (const f of listInboxFiles(sid)) {
      const m = readJson<MessageV2>(f);
      if (!m || m.legacy || TERMINAL.includes(m.state) || m.state === "escalated") continue;
      // v2：升级 = 催办。notify 是告知（FYI），不该进催办列表——2026-12-07 实测 896 条 escalated 里 886 是 notify。
      if (m.kind === "notify" && !m.requires_reply) continue;
      const base = sem.escalationBaseMs(m);
      if (base === null) continue;
      // 认领过的消息按 ACK_HOLD 计时（ack 是承诺：给认领人一个履约窗口）
      const ackHold = opts.ackHoldMs ?? Number(process.env.DIA_MSG_ACK_HOLD_MS || 4 * 3600_000);
      const limit = m.acked_at ? ackHold : m.requires_reply ? ackTtl : ttl;
      const age = nowMs - base;
      if (age <= limit) continue;
      mutate(sid, m.id, (x) => {
        x.state = "escalated";
        x.escalated_at = now();
        // v2：升级只改状态 + 催办，**不焚正文**（正文只在 close 时焚）。
        trace.snapshot("escalate.keep-body", { id: x.id, reason: "v2-only-close-burns" });
        trace.snapshot("escalate", { id: x.id, to: "escalated", age_ms: age, requires_reply: !!x.requires_reply });
        trace.fact({ event: "escalated", msg_id: x.id, thread_id: x.thread_id, actor: "escalate-due", to_state: "escalated", latency_ms: age });
        // 2026-12-08 用户指令：催办**先不外发**，只留内部记录（谁该被催、为什么）。
        trace.fact({
          event: "escalation.notice", msg_id: x.id, thread_id: x.thread_id, actor: "escalate-due",
          to_state: "escalated", note: `targets=recipient:${x.to.session_id},sender:${x.from.session_id} outbound=disabled`,
        });
      });
      out.push({ id: m.id, session: sid, age_ms: age });
    }
  }
  return out;
}

/** 放弃投递时的可见收尾：写 `inject.exhausted` + 打 `exhausted_at`，并给发送方发一条回执。
 *  为什么必须通知发送方：以前这条只在事件流里，发送方以为「已经发了」，30 分钟后正文还被焚了（P1）。
 *  `refs.exhausted_notice` 是防套娃标记：回执自己送不出去时不再给它发回执。 */
const EXHAUST_NOTICE_REF = "exhausted_notice";

function exhaustMessage(sid: string, m: MessageV2, reason: "attempts" | "ttl", ttlMs?: number): void {
  const at = now();
  let snapshot: MessageV2 | null = null;
  try {
    snapshot = mutate(sid, m.id, (x) => {
      x.exhausted_at = at;
      x.exhausted_reason = reason;
      delete x.next_retry_at;   // 常规重投到此为止（人工 deliver 仍可抢救）
      trace.fact({
        event: "inject.exhausted", msg_id: x.id, thread_id: x.thread_id, transport: "opencode-api",
        attempt: x.attempts || 0, ...(x.last_error ? { error_code: x.last_error } : {}),
        exhaust_reason: reason, ...(ttlMs !== undefined ? { ttl_ms: ttlMs } : {}),
        note: `reason=${reason}${ttlMs !== undefined ? ` ttl_ms=${ttlMs}` : ""} attempts=${x.attempts || 0}`,
      });
    });
  } catch { return; }
  if (!snapshot) return;
  if (snapshot.refs?.[EXHAUST_NOTICE_REF]) return; // 这条本身就是回执：别再套一层
  try {
    send({
      from: sid,
      to: snapshot.from.session_id,
      kind: "notify",
      subject: `[未送达] ${snapshot.subject}`.slice(0, 200),
      body: [
        `消息 ${snapshot.id} 未能送达 ${sid}（${reason === "ttl" ? "超过 TTL" : "重试次数用尽"}）。`,
        `最后错误：${snapshot.last_error || "unknown"}；尝试 ${snapshot.attempts || 0} 次。`,
        `正文未焚，可人工抢救：dia msg deliver ${sid} ${snapshot.id} --transport opencode-api --wake`,
        `或 dia msg show ${snapshot.id}`,
      ].join("\n"),
      refs: { [EXHAUST_NOTICE_REF]: snapshot.id },
      requiresReply: false,
      hops: 0,
    });
  } catch { /* 回执失败不影响主流程 */ }
}

/** 到期重投。
 *  · **需要唤醒**的消息（question/handoff/reply/`--requires-reply`/`--wake`）：上限按**时间**（TTL，默认 4h），
 *    不再受 `attempts>=3` 约束 —— 否则「接收方忙几轮」就把急消息永久躺死（P1）；
 *    未送达但已被升级（state=escalated）的也继续投：升级只是催人，不代表送达。
 *  · **只入队（notify）**：入队 ≠ 被消费。宽限后若仍未消费，不重发 resume:false（那是同一份排队副本，
 *    只会把 attempts 刷爆）；等到 promote 窗口（默认 5min）强制唤醒一次（`resume:true` + delivery=steer），
 *    写 `promoted_at` 后续重投沿用 wake（wake_by=promote）。`--no-wake` 显式压过的消息不自动 promote。
 *    真正投不出去（E_API_*）仍维持 `attempts<max` 的次数预算，用尽后写 `inject.exhausted`。
 *  · 正文只在「目标会话根本不存在」时才判死（undeliverable）；有记录就留着，人工还能 deliver。
 *  · 投递前拿 `deliver-<id>.lock`（与 short-retry 共用），拿不到就跳过（P2：不双投）。 */
export function retryDue(opts: { now?: Date; max?: number; ttlMs?: number } = {}): { id: string; session: string; channel: string; reason?: string }[] {
  const nowMs = (opts.now ?? new Date()).getTime();
  const maxAttempts = opts.max ?? 3;
  const ttlMs = opts.ttlMs ?? Number(process.env.DIA_MSG_TTL_MS || 4 * 3600_000);
  const out: { id: string; session: string; channel: string; reason?: string }[] = [];
  // 队列接受 ≠ 被消费：`injected_at` 只代表「宿主收进了 inbox」（2026-12-04 实测：reply 入队 4 分钟后
  // 才被用户输入顺带物化）。两个窗口分开：
  //  · 唤醒类已成功投递：给 queueGrace（默认 10min）等 exposed 扫描/收件人消费，避免 5min 一 upkeep 就重复投；
  //  · 只入队 notify：promote 窗口（默认 5min）内不重发 resume:false（那是同一份排队副本，旧逻辑每 5min
  //    重投一次、20min 就把 attempts 刷到 3 耗尽，永远到不了原 30min 的 promote 窗口）；超窗改强制唤醒一次。
  const queueGraceMs = Math.max(0, Number(process.env.DIA_MSG_QUEUE_GRACE_MS ?? 10 * 60_000));
  const promoteAfterMs = promoteWindowMs();
  const consumed = (m: MessageV2) => Boolean(m.delivered_at || m.exposed_at || m.acked_at);
  const queuedAgeMs = (m: MessageV2) => {
    const at = m.injected_at ? Date.parse(m.injected_at) : NaN;
    return Number.isFinite(at) ? nowMs - at : NaN;
  };
  const skipBurned = (m: MessageV2) => {
    if (m.legacy || m.burned_at || m.exhausted_at || consumed(m)) return true;
    if (m.injected_at) {
      if (m.wake === false) return true; // 显式 --no-wake：已入队就不再重复投，也不自动 promote
      const age = queuedAgeMs(m);
      if (Number.isFinite(age)) {
        // 非唤醒消息已入队：窗口内不要重发 resume:false（宿主里已有副本，再投只会制造重复 + 耗 attempts）
        if (!wakeDecisionFor(m).wake) return age < promoteAfterMs;
        if (age < queueGraceMs) return true; // 唤醒类刚入队：等 exposed 扫描/消费，别重复投
      }
    }
    return false;
  };
  // 扫描范围 = 登记过的会话 ∪ 所有 ses_* 收件箱（会话没登记也不该被漏掉：
  // 旧逻辑只遍历 listSessions() ⇒ 无登记会话的消息永远轮不到重试，ses_da21 75 条 0 送达）。
  const scanSids = new Set<string>();
  for (const rec of listSessions()) scanSids.add(rec.session_id);
  for (const sid of allSessionsWithInbox()) if (SESSION_RE.test(sid)) scanSids.add(sid);
  for (const sid of scanSids) {
    for (const f of listInboxFiles(sid)) {
      const m = readJson<MessageV2>(f);
      if (!m || skipBurned(m)) continue;
      // 新消息宽限：`send()` 写 pending → POST 首投进行中时，upkeep tick 并发扫到会抢跑再 POST 一次
      // （2026-12-31 E2E 实测：send 05:54:48.876 attempt1、upkeep 05:54:48.929 同 msg 又 attempt1 →
      //  宿主收到两份副本，listener 收到「重复投递」）。刚创建且还没落 attempts/injected 的短宽限跳过。
      const createdMs = Date.parse(m.created_at);
      if (!(m.attempts || 0) && !m.injected_at && Number.isFinite(createdMs) && nowMs - createdMs < 30_000) continue;
      const wake = wakeDecisionFor(m).wake;
      // 未送达的 escalated 消息：只要还需要唤醒，就继续投到 TTL（升级 ≠ 送达）
      if (TERMINAL.includes(m.state) && !(m.state === "escalated" && wake)) continue;
      const queuedAge = queuedAgeMs(m);
      const promote =
        !wake &&
        m.wake !== false &&                       // 显式 --no-wake：尊重「别叫醒」
        promoteAfterMs > 0 &&
        Number.isFinite(queuedAge) &&
        queuedAge >= promoteAfterMs &&
        !m.promoted_at;
      const created = Date.parse(m.created_at);
      // promote 也是唤醒：超 TTL 就不再唤醒（避免先 promote 一轮、下一轮才 TTL 判死）
      if ((wake || promote) && Number.isFinite(created) && nowMs - created > ttlMs) {
        exhaustMessage(sid, m, "ttl", ttlMs);
        continue;
      }
      // 已成功入队（injected_at）的 notify 不走 attempts 耗尽：后面按 promote 窗口唤醒，
      // 否则「先失败两次、第三次才成功入队」的消息会在 promote 前被 attempts=3 判死。
      if (!wake && !m.injected_at && (m.attempts || 0) >= maxAttempts) {
        exhaustMessage(sid, m, "attempts");
        continue;
      }
      const next = m.next_retry_at ? Date.parse(m.next_retry_at) : 0;
      if (next && next > nowMs) continue;
      // 与 short-retry 的互斥放在**真正投递**这一步（delivery claim），而不是「谁在排队」：
      // 用 retry 锁跳过会让 job 被一个正在 sleep 的 short-retry 饿死（最长 120s），
      // 急消息就又躺死了（P1）。claim 是 O_EXCL 的，拿不到就跳过，两次投递不可能同时发生。
      // 入队超过 promote 窗口仍未被消费 → 强制唤醒一次（否则 notify 只入队，目标空闲时永远不动）
      let target = m;
      if (promote) {
        const at = now();
        mutate(sid, m.id, (x) => { x.promoted_at = at; });
        target = { ...m, promoted_at: at } as MessageV2;
        appendRetryLog(m.id, `retry promote wake=true（入队 ${Math.round(queuedAge / 1000)}s 未被消费）`);
      }
      const claimed = withDeliveryClaim(m.id, () => notify(target));
      if (!claimed.ok) { appendRetryLog(m.id, "retry skipped reason=delivery-claim（另一条投递路径正在投）"); continue; }
      out.push({ id: m.id, session: sid, channel: claimed.value.notify?.channel || "mailbox-only", reason: claimed.value.notify?.reason });
    }
  }
  // 孤儿收敛（**仅当 API 通道不可用**时才走）：auto 模式下无登记会话的消息已由上面的 scanSids 循环
  // 重投（会话真实存在 → 正常送达；不存在 → API 404 按 attempts 预算耗尽 → exhaustMessage）。
  // 只有 API 急停/不适用（DIA_MSG_OPENCODE_API=off 等）时，没人认领的收件箱才继续按旧口径收 escalated。
  const alive = new Set(listSessions().map((s) => s.session_id));
  for (const sid of allSessionsWithInbox()) {
    if (!SESSION_RE.test(sid) || alive.has(sid)) continue;
    if (apiEligible({ session_id: sid }, apiChannelMode()).ok) continue;
    for (const f of listInboxFiles(sid)) {
      const m = readJson<MessageV2>(f);
      if (!m || m.legacy || m.burned_at) continue;
      if (TERMINAL.includes(m.state)) continue;
      const created = Date.parse(m.created_at);
      if (Number.isNaN(created) || nowMs - created <= UNDELIVERABLE_GRACE_MS) continue;
      try {
        mutate(sid, m.id, (x) => {
          x.state = "escalated";
          x.escalated_at = now();
        });
        trace.fact({
          event: "escalated", msg_id: m.id, thread_id: m.thread_id,
          actor: "retry-due-orphan", to_state: "escalated", note: "收件会话已不存在",
        });
        out.push({ id: m.id, session: sid, channel: "none", reason: "orphan" });
      } catch { /* 单条失败不影响整轮 */ }
    }
  }
  return out;
}


/** 定时维护入口：清扫终态正文 → 重投到期消息 → 超时升级 → 再清扫（把刚产生的终态收掉）。
 *  `dia job` 每 300s 调一次；开关头的清扫是关键：进程重启后第一轮就把遗留的终态正文清干净，不依赖手动 --apply。 */
export function upkeep(opts: { now?: Date; scan?: () => any } = {}): {
  retried: ReturnType<typeof retryDue>;
  escalated: ReturnType<typeof escalateDue>;
  swept: { scanned: number; burned: number };
  expired: { scanned: number; burned: number };
} {
  const head = sweepBurn();          // 开头：清「历史遗留 + 上次没跑完」的终态正文（幂等）
  const retried = retryDue({ now: opts.now });
  const escalated = escalateDue({ now: opts.now });
  // exposed 扫描（v2 方案 B）：给「指针进了模型请求」的消息补 exposed_at（由调用方注入，避免循环依赖）
  try { opts.scan?.(); } catch { /* 扫描失败不影响主流程 */ }
  // 老化回收：超过保留期的正文焚掉、状态置 expired（幂等）
  let expired = { scanned: 0, burned: 0 };
  try { expired = expireBodies({ now: opts.now }); } catch { /* ignore */ }
  try { archiveOld({ now: opts.now }); } catch { /* ignore */ }
  try { writeEscalationDigest({ now: opts.now }); } catch { /* ignore */ }
  const tail = sweepBurn();          // 结尾：把本轮升级/关闭产生的终态一并收掉
  return { retried, escalated, swept: { scanned: head.scanned, burned: head.burned + tail.burned }, expired };
}

/** 升级摘要（内部记录，不外发）：`state/escalation-digest.json`，供 `dia msg digest` 看「谁该被催」。 */
export function writeEscalationDigest(opts: { now?: Date } = {}): any {
  const nowMs = (opts.now ?? new Date()).getTime();
  const rows = allMessages().filter((m) => m.state === "escalated" && !m.archived_at);
  const byKind: Record<string, number> = {};
  let oldest = 0;
  for (const m of rows) {
    byKind[m.kind] = (byKind[m.kind] ?? 0) + 1;
    const t = Date.parse(m.created_at);
    if (!Number.isNaN(t)) oldest = Math.max(oldest, nowMs - t);
  }
  const digest = {
    generated_at: new Date(nowMs).toISOString(),
    count: rows.length,
    oldest_age_ms: oldest,
    by_kind: byKind,
    // 每条升级消息「该催谁」——只记录，不发
    targets: rows.slice(0, 50).map((m) => ({
      id: m.id, kind: m.kind, subject: m.subject,
      recipient: m.to.session_id, sender: m.from.session_id,
      escalated_at: (m as any).escalated_at ?? null,
    })),
  };
  const file = join(root(), "state", "escalation-digest.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(digest, null, 1) + "\n");
  return digest;
}

/** 归档：超过 DIA_MSG_ARCHIVE_MS（默认 365d）的消息打 archived_at，默认列表/统计不再计入。 */
export function archiveOld(opts: { now?: Date; archiveMs?: number } = {}): number {
  const nowMs = (opts.now ?? new Date()).getTime();
  const limit = opts.archiveMs ?? Number(process.env.DIA_MSG_ARCHIVE_MS || 365 * 86400_000);
  let n = 0;
  for (const sid of allSessionsWithInbox()) {
    if (!SESSION_RE.test(sid)) continue;
    for (const f of listInboxFiles(sid)) {
      const m = readJson<MessageV2>(f);
      if (!m || m.legacy || m.archived_at) continue;
      const t = Date.parse(m.created_at);
      if (Number.isNaN(t) || nowMs - t <= limit) continue;
      try {
        mutate(sid, m.id, (x) => { x.archived_at = now(); });
        n += 1;
      } catch { /* ignore */ }
    }
  }
  return n;
}

/** 老化回收（v2 §5.1）：超过 DIA_MSG_BODY_RETENTION_MS（默认 90d）的消息焚正文，
 *  状态置 `expired`（未完结但内容已回收；不进 backlog、可审计）。只处理未焚且有正文的。 */
export function expireBodies(opts: { now?: Date; retentionMs?: number; apply?: boolean } = {}): { scanned: number; burned: number } {
  const nowMs = (opts.now ?? new Date()).getTime();
  const retention = opts.retentionMs ?? Number(process.env.DIA_MSG_BODY_RETENTION_MS || 90 * 86400_000);
  const apply = opts.apply !== false;
  let scanned = 0;
  let burned = 0;
  for (const sid of allSessionsWithInbox()) {
    if (!SESSION_RE.test(sid)) continue;
    for (const f of listInboxFiles(sid)) {
      const m = readJson<MessageV2>(f);
      if (!m || m.legacy || m.burned_at) continue;
      if (!(m.body !== undefined && m.body !== "") && !m.body_ref) continue;
      const t = Date.parse(m.created_at);
      if (Number.isNaN(t) || nowMs - t <= retention) continue;
      scanned += 1;
      if (!apply) continue;
      try {
        mutate(sid, m.id, (x) => {
          if (burnBodyInPlace(x, "expired")) {
            if (!sem.isFinal(x)) x.state = "expired";
          }
        });
        burned += 1;
        trace.fact({ event: "burned", msg_id: m.id, thread_id: m.thread_id, actor: "retention", to_state: m.state, error_code: "expired" });
      } catch { /* 单条失败不影响整轮 */ }
    }
  }
  return { scanned, burned };
}
