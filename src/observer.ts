// dia collab observer（M3a）：只读看板 + 一次性 tick
// 设计：docs/design/comm-semantics.md §7
// 约束：一次只跑一个 tick（定时交给 dia job）；不写消息状态；不常驻；不联网。
import { accessSync, appendFileSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { delimiter } from "node:path";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as collab from "./collab.ts";
import * as paths from "./paths.ts";
import * as job from "./job.ts";

export interface Board {
  schema: 1;
  generated_at: string;
  interval_s: number;
  open: number;
  p0: number;
  p1: number;
  undelivered: number;
  oldest_age_ms: number;
  sessions: { id: string; open: number; oldest_age_ms: number }[];
  top: { id: string; class: number; subject: string; age_ms: number }[];
  escalations: number;
}

export interface ObserveOptions {
  now?: Date;
  /** 生产 cadence（秒）；默认取已有 board 的 interval_s，再退到 300 */
  intervalSec?: number;
  root?: string;
}

export interface BoardState {
  board: Board | null;
  /** 快照是否已过期/不可信 */
  stale: boolean;
  age_ms: number | null;
  missing: boolean;
  persisted: boolean;
}

/** 找到当前 dia 可执行文件（launchd/cron 的 PATH 不含 ~/.local/bin，必须写绝对路径） */
export function diaBin(): string {
  if (process.env.DIA_BIN) return process.env.DIA_BIN;
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, "dia");
    try { accessSync(p, constants.X_OK); return p; } catch { /* next */ }
  }
  return "dia";
}

export const DEFAULT_INTERVAL_S = 300;
export const MIN_INTERVAL_S = 60;
export const MAX_INTERVAL_S = 450;

export function normInterval(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v)) return DEFAULT_INTERVAL_S;
  const n = Math.trunc(v);
  // 调度器（cron）只接受整分 → 只收 60 的倍数；非倍数会让 Linux 装不上、平台间 board/job 漂移
  if (n < MIN_INTERVAL_S || n > MAX_INTERVAL_S || n % 60 !== 0) return DEFAULT_INTERVAL_S;
  return n;
}

/** TTL = 2×interval，且必须 > interval+60s；上限 900s */
export function ttlMs(intervalSec: number): number {
  const base = normInterval(intervalSec);
  return Math.min(900_000, Math.max(base * 2000, base * 1000 + 60_000));
}

const rootOf = (o: ObserveOptions) => o.root ?? join(paths.diaHome(), "collab");
const stateDir = (o: ObserveOptions) => join(rootOf(o), "state");
const metricsDir = (o: ObserveOptions) => join(rootOf(o), "metrics");
const boardFile = (o: ObserveOptions) => join(stateDir(o), "board.json");
const escalatedFile = (o: ObserveOptions) => join(stateDir(o), "escalated.json");
const escalationsFile = (o: ObserveOptions) => join(rootOf(o), "escalations.jsonl");

const ts = (s?: string) => { if (!s) return null; const t = Date.parse(s); return Number.isNaN(t) ? null : t; };

export function boardPath(root?: string): string { return join(root ?? join(paths.diaHome(), "collab"), "state", "board.json"); }

const TERMINAL = new Set(["replied", "closed", "expired"]);
const SLA_MS: Record<number, number> = { 0: 30 * 60_000, 1: 4 * 3600_000 };

/** 纯计算：扫描消息 → board（不写盘） */
export function buildBoard(opts: ObserveOptions = {}): Board {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  // 写 board 时以调度器声明为准（board 只是副本）；job 未注册才回退到显式参数/旧 board/默认值
  const interval = normInterval(opts.intervalSec ?? jobInterval() ?? readInterval(opts));
  const all = collab.allMessages().filter((m) => !m.legacy && !TERMINAL.has(m.state));
  const age = (m: any) => { const t = ts(m.created_at); return t === null ? 0 : Math.max(0, nowMs - t); };
  const cls = (m: any) => (typeof m.class_snapshot === "number" ? m.class_snapshot : 2);

  const sessions = new Map<string, { id: string; open: number; oldest_age_ms: number }>();
  for (const m of all) {
    const s = sessions.get(m.to.session_id) ?? { id: m.to.session_id, open: 0, oldest_age_ms: 0 };
    s.open++;
    s.oldest_age_ms = Math.max(s.oldest_age_ms, age(m));
    sessions.set(m.to.session_id, s);
  }

  const top = all.slice()
    .sort((a, b) => cls(a) - cls(b) || age(b) - age(a))
    .slice(0, 5)
    .map((m) => ({ id: m.id, class: cls(m), subject: m.subject, age_ms: age(m) }));

  const escalated = all.filter((m) => {
    const c = cls(m); const limit = SLA_MS[c];
    return limit !== undefined && !m.delivered_at && age(m) > limit;
  });

  return {
    schema: 1,
    generated_at: now.toISOString(),
    interval_s: interval,
    open: all.length,
    p0: all.filter((m) => cls(m) === 0).length,
    p1: all.filter((m) => cls(m) === 1).length,
    undelivered: all.filter((m) => !m.delivered_at).length,
    oldest_age_ms: all.reduce((x, m) => Math.max(x, age(m)), 0),
    sessions: [...sessions.values()].sort((a, b) => b.oldest_age_ms - a.oldest_age_ms),
    top,
    escalations: escalated.length,
  };
}

/** 调度器注册的 interval（唯一事实源）；未注册/非周期（calendar）返回 undefined。 */
export function jobInterval(): number | undefined {
  try {
    const reg = JSON.parse(readFileSync(join(job.jobRootResolved(), "tasks", "registry.json"), "utf8"))?.tasks || {};
    const key = Object.keys(reg).find((k) => k === "collab-observe");
    const n = Number(String(reg[key]?.interval ?? "").trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch { return undefined; }
}

/** 在 PATH 里找可执行文件绝对路径。launchd/cron 的 PATH 不含 ~/.yan-agent/bin，
 *  投递又靠裸 `opencode` ⇒ 必须把绝对路径钉进定时任务（2026-12-04 E_API_SPAWN 事故）。 */
export function resolveOnPath(name: string, envPath = process.env.PATH || ""): string | null {
  const candidates: string[] = [];
  for (const dir of envPath.split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    try { if (existsSync(p)) candidates.push(p); } catch { /* ignore */ }
  }
  // 常见安装位置兜底：交互 shell 的 PATH 有 ~/.opencode/bin，但 launchd/别的机器不一定
  try {
    const p = join(homedir(), ".opencode", "bin", name);
    if (existsSync(p) && !candidates.includes(p)) candidates.push(p);
  } catch { /* ignore */ }
  // 优先真二进制，别被 PATH 靠前的 `~/.yan-agent/bin/opencode`（凭据包装器软链）挡住：
  //  · 非软链：直接是二进制；
  //  · 软链但 realpath basename === name：Homebrew/Nix 这类正常 shim（真身仍是同名可执行文件）；
  //  · 软链指向别的名字（yan-cred-launcher 等包装器）：排到最后。
  const resolvedName = (p: string): string => { try { return basename(realpathSync(p)); } catch { return ""; } };
  for (const p of candidates) {
    try { if (!lstatSync(p).isSymbolicLink()) return p; } catch { /* ignore */ }
  }
  for (const p of candidates) {
    if (resolvedName(p) === name) return p;
  }
  return candidates[0] ?? null;
}

export interface DurableJobState {
  registered: boolean;
  /** 调度载体是否真的在位（plist / systemd unit / crontab 条目） */
  carrier: boolean;
  interval?: number;
}

/** 定时任务的**真实**状态：registry 登记 ≠ 调度器里还在（2026-11-13/12-04 两次事故）。 */
export function jobState(name: string): DurableJobState {
  let reg: any = null;
  try {
    reg = (JSON.parse(readFileSync(join(job.jobRootResolved(), "tasks", "registry.json"), "utf8"))?.tasks || {})[name] || null;
  } catch { /* none */ }
  if (!reg) return { registered: false, carrier: false };
  const n = Number(String(reg.interval ?? "").trim());
  return {
    registered: true,
    carrier: carrierPresent(reg, name),
    interval: Number.isFinite(n) && n > 0 ? n : undefined,
  };
}

function readInterval(opts: ObserveOptions): number | undefined {
  try {
    const raw = JSON.parse(readFileSync(boardFile(opts), "utf8"));
    return typeof raw?.interval_s === "number" ? raw.interval_s : undefined;
  } catch { return undefined; }
}

function chmodDir(dir: string) { try { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); } catch { /* ignore */ } }
function writeFile600(path: string, data: string) {
  const tmp = `${path}.tmp.${process.pid}.${Math.random().toString(16).slice(2)}`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
  try { chmodSync(path, 0o600); } catch { /* ignore */ }
}

/** 一次性 tick：写 board/metrics/escalations；返回 board */
export function observe(opts: ObserveOptions = {}): Board {
  const now = opts.now ?? new Date();
  const interval = normInterval(opts.intervalSec ?? jobInterval() ?? readInterval(opts));
  const board = buildBoard({ ...opts, now, intervalSec: interval });
  const done = (b: Board): Board => b;

  chmodDir(stateDir(opts));
  writeFile600(boardFile(opts), JSON.stringify(board, null, 1) + "\n");

  try {
    const day = board.generated_at.slice(0, 10);
    const st = collab.messageStats({ since: "7d", now });
    chmodDir(metricsDir(opts));
    writeFile600(join(metricsDir(opts), `${day}.json`), JSON.stringify(st, null, 1) + "\n");
  } catch { /* 指标失败不影响 board */ }

  // 升级事件：按 `${id}:${class}` 去重（状态文件只是「当前仍升级中」集合，有界）
  try {
    const currently = buildEscalations(opts, now);
    const keys = new Set(currently.map((e) => `${e.id}:${e.class}`));
    let prev: string[] = [];
    try { const raw = JSON.parse(readFileSync(escalatedFile(opts), "utf8")); if (Array.isArray(raw)) prev = raw.filter((x) => typeof x === "string"); } catch { /* none */ }
    const seen = new Set(prev);
    const fresh = currently.filter((e) => !seen.has(`${e.id}:${e.class}`));
    if (fresh.length) {
      chmodDir(rootOf(opts));
      appendFileSync(escalationsFile(opts), fresh.map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
      try { chmodSync(escalationsFile(opts), 0o600); } catch { /* ignore */ }
    }
    writeFile600(escalatedFile(opts), JSON.stringify([...keys].sort(), null, 1) + "\n");
  } catch { /* ignore */ }

  return done(board);
}

function buildEscalations(opts: ObserveOptions, now: Date) {
  const nowMs = now.getTime();
  const out: any[] = [];
  for (const m of collab.allMessages()) {
    if (m.legacy || TERMINAL.has(m.state)) continue;
    const c = typeof m.class_snapshot === "number" ? m.class_snapshot : 2;
    const limit = SLA_MS[c];
    if (limit === undefined || m.delivered_at) continue;
    const t = ts(m.created_at);
    const age = t === null ? 0 : Math.max(0, nowMs - t);
    if (age > limit) out.push({ ts: now.toISOString(), id: m.id, class: `P${c}`, age_ms: age, kind: "undelivered" });
  }
  return out;
}

/** 读缓存状态（不写盘）：fresh / stale / missing */
export function readBoardState(opts: ObserveOptions = {}): BoardState {
  const now = opts.now ?? new Date();
  let raw: any = null;
  try { raw = JSON.parse(readFileSync(boardFile(opts), "utf8")); } catch { raw = null; }
  const missing = !raw || raw.schema !== 1;
  const at = missing ? null : ts(raw.generated_at);
  const age = at === null ? null : now.getTime() - at;
  const interval = normInterval(raw?.interval_s ?? opts.intervalSec);
  const ttl = ttlMs(interval);
  const future = at !== null && at > now.getTime() + 5_000;
  const fresh = !missing && age !== null && age >= 0 && !future && age <= ttl;
  if (fresh) return { board: raw as Board, stale: false, age_ms: age, missing: false, persisted: true };
  const computed = buildBoard({ ...opts, now, intervalSec: interval });
  return { board: computed, stale: true, age_ms: age, missing: missing || future, persisted: false };
}

/** 兼容包装：返回 board（缺失/过期时内存现算，不写盘） */
export function readBoard(opts: ObserveOptions = {}): Board {
  return readBoardState(opts).board!;
}

/**
 * 幂等**校正**观察器定时：缺则装、interval/命令不对则重装、正确则 noop。
 * interval 单一事实源 = job registry（默认 300s，必须 60 的倍数）；board.interval_s 只是副本。
 * 返回错误信息或 null。由 `dia collab enable` 调用。
 */
export function ensureJob(desired = DEFAULT_INTERVAL_S): string | null {
  return ensureTask("collab-observe", `collab observe --interval ${normInterval(desired)}`, "collab board 刷新（dia collab enable 注册）", desired);
}

/** 消息维护定时：重投到期消息 + 超时升级（同属 dia collab enable 注册）。 */
export function ensureUpkeepJob(desired = DEFAULT_INTERVAL_S): string | null {
  return ensureTask("msg-upkeep", "msg upkeep", "dia msg 重投/超时升级（dia collab enable 注册）", desired);
}

/**
 * 载体是否真的在位：registry 只说明「登记过」，不代表调度器里还有条目。
 * 2026-11-13 实测事故：crontab 条目被外部重写抹掉后 registry 仍留着 → 旧逻辑在 Linux 上
 * 直接认为「已正确」而跳过重装，`dia collab enable` 报成功、board 却一直是旧的。
 */
export function carrierPresent(reg: any, name: string): boolean {
  // 测试隔离模式下不触真实调度器（安装/卸载同样跳过）
  if (process.env.DIA_JOB_NO_LAUNCHD === "1") return true;
  const backend = String(reg.backend || (process.platform === "darwin" ? "launchd" : "cron"));
  const label = String(reg.label || `local.dia-job-${name}`);
  // #273：adopt 任意 systemd unit 时 registry 会记 `unit`（socket/path/mount 等后缀无法靠 label 拼出来）
  const unit = String(reg.unit || "");
  if (backend === "launchd") {
    return existsSync(join(homedir(), "Library", "LaunchAgents", `${label}.plist`));
  }
  if (backend === "systemd") {
    return existsSync(join(paths.xdgConfig(), "systemd", "user", unit || `${label}.service`));
  }
  // periodic 的 systemd timer 后端（2026-11-16；无 cron 的发行版）
  if (backend === "systemd-timer") {
    return existsSync(join(paths.xdgConfig(), "systemd", "user", unit || `${label}.timer`));
  }
  try {
    const bin = process.env.DIA_JOB_CRONTAB_BIN || "crontab";
    const out = execFileSync(bin, ["-l"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.includes(`# dia-job:${name}`) || out.includes(`# yan-task:${name}`);
  } catch { return false; }
}

function ensureTask(NAME: string, subcmd: string, desc: string, desired = DEFAULT_INTERVAL_S): string | null {
  try {
    // 临时根（数据根 / DIA_HOME / job 根任一在 tmp）不注册持久定时：
    // 否则测试会把 launchd 指向 /var/folders 的脏任务（实测事故），且 cmd 里还会固化临时 DIA_HOME
    const jobRootNow = job.jobRootResolved();
    const sandboxRoots = [process.env.DIA_ROOT, process.env.DIA_DATA_DIR, process.env.DIA_HOME, jobRootNow].filter(Boolean) as string[];
    const ephemeral = sandboxRoots.some((p) => job.isEphemeralPath(p));
    if (ephemeral && process.env.DIA_JOB_NO_LAUNCHD !== "1" && process.env.DIA_JOB_ALLOW_EPHEMERAL !== "1") {
      return `E_JOB_ROOT_EPHEMERAL: 沙箱根（${sandboxRoots.find((p) => job.isEphemeralPath(p))}）在临时目录，跳过定时注册`;
    }
    const bin = diaBin();
    // 定时器跑在 launchd/cron 里，PATH 不含 ~/.local/bin：裸 "dia" 必然 127 → 宁可注册失败
    if (!bin.startsWith("/")) return "E_NO_DIA_BIN: 找不到 dia 的绝对路径（设 DIA_BIN）";

    const interval = normInterval(desired);
    const envPairs: [string, string][] = [];
    // msg-upkeep 会 spawn `opencode api`：把绝对路径钉进 DIA_MSG_API_BIN（缺则启动时 100% E_API_SPAWN）
    const apiBin = NAME === "msg-upkeep" ? process.env.DIA_MSG_API_BIN || resolveOnPath("opencode") : null;
    // 钉 PATH：launchd/cron 的默认 PATH 不含 ~/.yan-agent/bin、~/.local/bin ⇒ 裸命令 127 / E_API_SPAWN；
    // 再把 apiBin 所在目录前置（真二进制找到后，包装器/嵌套 spawn 也能定位）。
    let jobPath = process.env.PATH || "";
    if (apiBin) {
      const dir = dirname(apiBin);
      if (dir && !jobPath.split(delimiter).includes(dir)) jobPath = jobPath ? `${dir}${delimiter}${jobPath}` : dir;
    }
    if (jobPath) envPairs.push(["PATH", jobPath]);
    for (const k of ["DIA_ROOT", "DIA_HOME"] as const) {
      if (process.env[k]) envPairs.push([k, String(process.env[k])]);
    }
    if (apiBin) envPairs.push(["DIA_MSG_API_BIN", apiBin]);
    const envPrefix = envPairs
      .map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'`)
      .join(" ");
    const cmd = `${envPrefix ? envPrefix + " " : ""}'${bin}' ${subcmd}`;
    const expectedApiBin = apiBin ? `DIA_MSG_API_BIN='${apiBin.replace(/'/g, "'\\''")}'` : "";
    const expectedPath = jobPath ? `PATH='${jobPath.replace(/'/g, "'\\''")}'` : "";

    let tasks: Record<string, any> = {};
    try { tasks = JSON.parse(readFileSync(join(job.jobRootResolved(), "tasks", "registry.json"), "utf8"))?.tasks || {}; } catch { /* none */ }
    const key = Object.keys(tasks).find((k) => k === NAME);
    if (key) {
      const reg = tasks[key] || {};
      const sameInterval = Number(String(reg.interval ?? "").trim()) === interval;
      const regCmd = String(reg.cmd || "");
      // cmd 也要对齐：老注册没有钉 PATH/DIA_MSG_API_BIN → 同样算「需重装」，否则永远修不好 E_API_SPAWN
      const sameCmd =
        regCmd.includes(subcmd.split(" ")[0] === "msg" ? "msg upkeep" : "collab observe") &&
        regCmd.includes("PATH=") &&
        (!expectedPath || regCmd.includes(expectedPath)) &&
        (!apiBin || regCmd.includes(expectedApiBin));
      // 注册在但载体丢了（plist / systemd unit / crontab 条目被删）→ 必须重装
      if (sameInterval && sameCmd && carrierPresent(reg, NAME)) {
        job.pinJobRoot(job.jobRootResolved()); // 已正确 → 顺手落钉，之后永不被 legacy 抢走
        return null;
      }
      // 校正：先卸载旧注册，再按当前口径重装（避免重复 label / 旧 interval 自锁）
      try { job.runJobCapture(["uninstall", NAME]); } catch { /* 旧注册不存在也无妨 */ }
    }

    const base = ["install", NAME, "--desc", desc, "--interval", String(interval), "--cmd", cmd];
    let r = job.runJobCapture(base);
    // 门控 rc=4：npm 全局的 `dia` 不是 git checkout，class=unknown。命令本身固定且稳定，按逃生舱重试一次。
    if (r.status === 4) r = job.runJobCapture([...base, "--allow-unstable"]);
    if (r.status !== 0) return (r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n")[0];
    return null;
  } catch (e: any) {
    return e?.message || String(e);
  }
}

/** 对称清理：卸载定时注册 + 删派生的 board/escalated（metrics/escalations 历史保留）。 */
export function removeJob(): void {
  for (const n of ["collab-observe", "msg-upkeep"]) {
    try { job.runJobCapture(["uninstall", n]); } catch { /* 未注册也无妨 */ }
  }
  for (const f of [boardFile({}), escalatedFile({})]) { try { rmSync(f, { force: true }); } catch { /* ignore */ } }
}

export function boardFileMode(opts: ObserveOptions = {}): number {
  try { return statSync(boardFile(opts)).mode & 0o777; } catch { return 0; }
}
