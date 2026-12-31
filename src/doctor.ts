// doctor.ts — 组合自检：把各能力的「是否健康」收成一个入口
//
// 只做组合与判定，不实现检查逻辑：
//   persona verify / kit verify / default_agent / kb 索引 / wt 包 / job 包
// 退出码：0 全绿；1 有 warn；2 有 fail（便于脚本与 CI 判定）
import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as persona from "./persona.ts";
import * as defaultMsg from "./default-msg.ts";
import * as defaultCollab from "./default-collab.ts";
import * as kit from "./kit.ts";
import * as scope from "./scope.ts";
import * as active from "./active.ts";
import * as dsh from "./dsh.ts";
import * as platforms from "./platforms.ts";
import * as deps from "./deps.ts";
import * as paths from "./paths.ts";
import * as observer from "./observer.ts";
import * as exposeScan from "./expose-scan.ts";
import * as collab from "./collab.ts";
import * as msgEvents from "./msg-events.ts";
import * as job from "./job.ts";
import * as service from "./service.ts";
import { indexStatus, type IndexStatus } from "./kb.ts";

export interface Check { name: string; status: "ok" | "warn" | "fail"; detail: string }

const home = () => process.env.DIA_HOME || homedir();

// 平台自检只报告「装没装、版本在不在支持范围」，不判红：渲染不需要宿主，运行才需要。
// 数据来自单一事实源 docs/platforms/registry.json（安装版在 <install>/registry/platforms.json）。
function depsChecks(): Check[] {
  const entries = deps.load();
  if (!entries.length) return [{ name: "deps", status: "warn", detail: "依赖登记未安装（docs/deps.jsonl）" }];
  // 缺宿主默认只 warn；但已安装 service 声明了该 host → 服务真跑不起来，升 fail
  const s = deps.summary(entries, { requiredHosts: service.requiredHosts() });
  return [{ name: "deps", status: s.status, detail: s.detail }];
}

function platformChecks(): Check[] {
  const reg = platforms.load();
  if (!reg) return [{ name: "platforms", status: "warn", detail: "平台注册表未安装（docs/platforms/registry.json）" }];
  return platforms.checks(reg).map((c) => ({ ...c, status: c.status as Check["status"] }));
}

/** detail 里的重建命令要能直接复制执行：含 shell 元字符时加单引号（导出仅为单测覆盖转义）。 */
/** #295：msg-upkeep 是重试/升级/焚正文的唯一驱动器；它没跑 = 所有兜底只在手动执行时成立。 */
function collabUpkeepCheck(): Check {
  const name = "collab.upkeep";
  try { if (!defaultMsg.status(undefined).enabled) return { name, status: "ok", detail: "dia-msg 未启用（跳过）" }; } catch { /* ignore */ }
  const st = observer.jobState("msg-upkeep");
  if (!st.registered) return { name, status: "warn", detail: "msg-upkeep 定时未注册（修复：dia collab enable）" };
  if (!st.carrier) return { name, status: "warn", detail: "msg-upkeep 已登记但调度载体缺失（plist/unit/crontab 被删）；修复：dia collab enable" };
  return { name, status: "ok", detail: `msg-upkeep job=${st.interval ?? "?"}s` };
}

function collabObserverCheck(): Check {
  const name = "collab.observer";
  // 未启用 dia-msg 的机器不该因为「没有观察器」被标黄
  try { if (!defaultMsg.status(undefined).enabled) return { name, status: "ok", detail: "dia-msg 未启用（跳过）" }; } catch { /* ignore */ }
  const boardPath = join(paths.diaHome(), "collab", "state", "board.json");
  const statePath = join(paths.diaHome(), "collab", "state");
  let tasks: Record<string, any> = {};
  try { tasks = JSON.parse(readFileSync(join(job.jobRootResolved(), "tasks", "registry.json"), "utf8"))?.tasks || {}; } catch { /* none */ }
  const key = Object.keys(tasks).find((k) => k === "collab-observe");
  if (!key) return { name, status: "warn", detail: "观察器定时未注册（修复：dia collab enable）" };
  const reg = tasks[key] || {};
  // 注册在 ≠ 调度器里还有条目（2026-11-13 事故：crontab 被外部重写抹掉，registry 还留着）
  if (!observer.carrierPresent(reg, "collab-observe")) {
    return { name, status: "warn", detail: `定时已注册但调度载体缺失（${reg.backend || "periodic"}）；修复：dia collab enable` };
  }
  let board: any = null;
  try { board = JSON.parse(readFileSync(boardPath, "utf8")); } catch { /* none */ }
  if (!board) return { name, status: "warn", detail: "定时已注册但 board 未生成（先跑 dia collab observe）" };

  const issues: string[] = [];
  try { const m = statSync(boardPath).mode & 0o777; if (m & 0o077) issues.push(`board 权限 ${m.toString(8)}（应 600）`); } catch { /* ignore */ }
  try { const m = statSync(statePath).mode & 0o777; if (m & 0o077) issues.push(`state 目录权限 ${m.toString(8)}（应 700）`); } catch { /* ignore */ }

  // interval 唯一事实源 = job registry；calendar 型（非数字）只跳过 interval 校验
  const rawInterval = String(reg.interval ?? "").trim();
  const parsed = Number(rawInterval);
  const interval = Number.isFinite(parsed) && parsed > 0 ? parsed : observer.DEFAULT_INTERVAL_S;
  if (Number.isFinite(parsed) && parsed > 0) {
    if (parsed % 60 !== 0 || parsed > observer.MAX_INTERVAL_S) {
      issues.push(`job interval=${parsed}s 不可调度（须为 60 的倍数且 ≤${observer.MAX_INTERVAL_S}s；修复：dia collab enable）`);
    } else if (typeof board.interval_s === "number" && board.interval_s !== parsed) {
      issues.push(`interval 不一致：board=${board.interval_s}s / job=${parsed}s（修复：dia collab enable）`);
    }
  }
  const age = Date.now() - Date.parse(board.generated_at);
  const ttl = observer.ttlMs(interval);
  if (!Number.isFinite(age) || age < -5_000) issues.push("board 时间戳异常（未来/不可解析）");
  else if (age > ttl) issues.push(`board ${Math.round(age / 60000)} 分钟未刷新（> ${Math.round(ttl / 1000)}s）`);

  return { name, status: issues.length ? "warn" : "ok", detail: issues[0] ?? `job=${interval}s · board ${Math.round(Math.max(0, age) / 60000)} 分钟前` };
}

export function quoteArg(v: string): string {
  return /^[\w.@%+=:,\/-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`;
}

/** 路径是否落在 npm 全局包 @minonl/dia 里（包管理器无关：pnpm/yarn/bun 也走 node_modules）。 */
export function npmOwnedPath(p: string): boolean {
  return /(^|[\\/])node_modules[\\/]@minonl[\\/]dia([\\/]|$)/.test(p);
}

/**
 * shim 形态的包管理器全局安装：pnpm / yarn-berry 在全局 bin 放的是**脚本**（不是软链），
 * 内容里带包路径 —— 只看 realpath 会把这类安装误判成「脚本安装」。
 */
export function pkgShimPath(p: string): boolean {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > 1024 * 1024) return false;
    const fd = openSync(p, "r");
    try {
      const buf = Buffer.alloc(8192);
      const n = readSync(fd, buf, 0, buf.length, 0);
      return /@minonl\/dia|node_modules\/(@minonl\/)?dia\//.test(buf.subarray(0, n).toString("utf8"));
    } finally { closeSync(fd); }
  } catch { return false; }
}

/** 已知包管理器全局 bin 目录（volta 的同名二进制 shim 不含包路径，只能靠目录归属判断）。 */
export function pkgBinDirOwned(p: string): boolean {
  const d = realOrSelf(dirname(p));
  const home = homedir();
  const known = [
    join(home, ".volta/bin"), join(home, ".bun/bin"), join(home, ".yarn/bin"),
    join(home, ".pnpm-global/bin"), join(home, ".local/share/pnpm"), join(home, ".npm-global/bin"),
    process.env.PNPM_HOME, process.env.YARN_GLOBAL_FOLDER,
    process.env.VOLTA_HOME ? join(process.env.VOLTA_HOME, "bin") : "",
    process.env.BUN_INSTALL ? join(process.env.BUN_INSTALL, "bin") : "",
  ].filter(Boolean);
  return known.some((k) => realOrSelf(k) === d);
}

/** 包管理器全局安装（软链形态看 realpath，shim 形态看内容，volta 看 bin 目录归属）。 */
export function pkgOwnedPath(p: string): boolean {
  return npmOwnedPath(p) || pkgShimPath(p) || pkgBinDirOwned(p);
}

function realOrSelf(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/**
 * `command -v dia` 的等价实现：PATH 里第一个可执行的 `dia`。
 * 脚本里看不到 shell 函数/alias，因此这里也只认文件；找不到返回 null（调用方降级）。
 */
export function whichDia(pathEnv: string = process.env.PATH || ""): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const cand = join(dir, "dia");
    try {
      const st = statSync(cand); // 跟随软链：断链会抛错 → 该目录跳过
      if (!st.isFile()) continue;
      if (process.platform !== "win32" && (st.mode & 0o111) === 0) continue;
      return cand;
    } catch { /* 该目录没有可用的 dia */ }
  }
  return null;
}

/**
 * install_shadow：脚本安装与包管理器全局安装「互相遮挡」的可见化。
 * 判据是**双向一致**——installDir() 与 `command -v dia` 的真实路径必须同属包管理器安装或同属脚本安装。
 * 包管理器一致安装（install 与 PATH bin 都在 `node_modules/@minonl/dia` 下）必须 pass，不能误报。
 * bin 是 pnpm/yarn 的 shim 脚本时按内容识别（软链形态只看 realpath 会漏）。
 */
function installShadowCheck(): Check {
  const name = "install_shadow";
  const install = paths.installDir();
  const installNpm = npmOwnedPath(realOrSelf(install));
  // 源码 checkout（bun run dev / bun packages/cli/src/index.ts）不是「安装」，比出来只会误报：
  // 跳过一致性判定，只在真的安装根（npm 包或脚本安装有 install.json）上判。
  if (!installNpm && !existsSync(join(install, "install.json"))) {
    return { name, status: "ok", detail: `源码运行（install=${install} 无 install.json，跳过一致性判定）` };
  }
  const bin = whichDia();
  if (!bin) return { name, status: "ok", detail: `PATH 中没有 dia（跳过一致性判定；install=${install}）` };
  const binReal = realOrSelf(bin);
  const binNpm = pkgOwnedPath(binReal);
  const kind = (npm: boolean) => (npm ? "包管理器全局安装" : "脚本安装");
  if (installNpm === binNpm) {
    return { name, status: "ok", detail: `一致（${kind(installNpm)}）：install=${install}；PATH dia=${binReal}` };
  }
  // 修复方向跟着「谁是预期安装」走；npm 方向给一条可直接复制的命令（不真的调 npm，确定性优先）
  const fix = `npm i -g @minonl/dia@latest && ln -sfn "$(npm prefix -g)/bin/dia" ${quoteArg(bin)}`;
  return {
    name,
    status: "warn", // 脚本安装已降级为「开发/离线通道」，遮蔽只提示不判红
    detail: `安装类型不一致：install=${install}（${kind(installNpm)}）但 PATH dia=${binReal}（${kind(binNpm)}）；修复：${fix}`,
  };
}

/**
 * job.health：已登记任务的**最近一次运行结论**（只读 state，不执行任何东西）。
 * 为什么需要：`dia doctor` 曾出现「persona 全绿 verdict=ok，但 selfcheck 连红 20h / 2 个 job 未加载」，
 * 诊断面缺了 job 这一层。这里只做**只读聚合**，且只判 warn —— 不改变 verdict 分布。
 */
export function jobHealthCheck(): Check {
  const name = "job.health";
  const root = job.jobRootResolved();
  const reg = join(root, "tasks", "registry.json");
  if (!existsSync(reg)) return { name, status: "ok", detail: `无 registry（${root}）` };
  let tasks: Record<string, any> = {};
  try {
    tasks = JSON.parse(readFileSync(reg, "utf8")).tasks || {};
  } catch {
    return { name, status: "warn", detail: `registry 解析失败：${reg}` };
  }
  const names = Object.keys(tasks);
  if (!names.length) return { name, status: "ok", detail: "未登记任务" };
  const bad: string[] = [];
  for (const n of names) {
    const f = join(root, "tasks", `${n}.state.jsonl`);
    const isService = String(tasks[n]?.type || "") === "service";
    // service 是长驻进程：state 只在退出时写 → 刚装好/正在跑时天然没有 state，不该报「无 state」
    if (!existsSync(f)) { if (!isService) bad.push(`${n}: 无 state`); continue; }
    const lines = readFileSync(f, "utf8").trim().split("\n").filter(Boolean);
    if (!lines.length) { if (!isService) bad.push(`${n}: 空 state`); continue; }
    try {
      const j = JSON.parse(lines[lines.length - 1]);
      const verdict = String(j?.verdict || "");
      if (verdict && verdict !== "ok") bad.push(`${n}: ${verdict}${j?.type ? `（${j.type}）` : ""}`);
    } catch {
      bad.push(`${n}: state 损坏`);
    }
  }
  if (!bad.length) return { name, status: "ok", detail: `${names.length} 个任务最近一次均 ok` };
  const shown = bad.slice(0, 4).join("; ");
  return {
    name,
    status: "warn",
    detail: `${bad.length}/${names.length} 个任务最近一次非 ok：${shown}${bad.length > 4 ? " …" : ""}（看日志：dia job logs <name>）`,
  };
}

/**
 * job.copy：`$JOB_ROOT/bin/dia-job` 副本是否跟随当前包版本。
 * 副本由 install.sh 一次性拷入，`dia update` 不会动它 → 升级后裸跑可能仍是旧逻辑。
 * 只 warn（不判 fail）：不影响 `dia job`（走包内副本），且自动修复在 postinstall/update。
 */
function jobCopyCheck(): Check {
  const name = "job.copy";
  const root = job.jobRootResolved();
  const copy = join(root, "bin", "dia-job");
  if (!existsSync(copy)) return { name, status: "ok", detail: `无副本（未走 install.sh 布局；${root}）` };
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = [join(here, "..", "packages", "job"), join(here, "..", "..", "packages", "job")]
    .find((p) => existsSync(join(p, "bin", "dia-job")));
  if (!pkg) return { name, status: "ok", detail: "包内副本未找到（跳过）" };
  try {
    const a = readFileSync(join(pkg, "bin", "dia-job"));
    const b = readFileSync(copy);
    if (a.equals(b)) return { name, status: "ok", detail: `一致（${copy}）` };
    return { name, status: "warn", detail: `副本落后于当前包：${copy}（修复：dia postinstall）` };
  } catch (e: any) {
    return { name, status: "warn", detail: `比对失败：${e?.message || e}` };
  }
}

/** bootstrap：内置能力是否跟随当前包版本（升级 dia 后提示刷新，不需要用户手装）。 */
/** job.root：根一致性 + launchd 是否在跑旧根脚本（split-brain）+ 临时根。 */
function jobRootCheck(): Check {
  const name = "job.root";
  const source = job.jobRootSource();
  const cur = job.jobRootResolved();
  const sandbox = Boolean(process.env.DIA_ROOT || process.env.DIA_DATA_DIR || process.env.DIA_HOME || process.env.DIA_JOB_ROOT);
  if (job.isEphemeralPath(cur)) {
    // 显式覆盖了数据根/任务根 = 测试或沙箱：不判红（写入门控已挡住真调度注册）
    if (sandbox || process.env.DIA_JOB_NO_LAUNCHD === "1") return { name, status: "ok", detail: `沙箱/临时根 ${cur}（跳过一致性判定）` };
    return { name, status: "fail", detail: `job 根在临时目录：${cur}（设 DIA_JOB_ROOT 到稳定目录）` };
  }
  const legacyRoots = job.legacyJobRoots();
  // split-brain：当前注册的任务，其 plist 却指向旧根脚本 → 注册与实跑分叉
  try {
    const tasks = JSON.parse(readFileSync(join(cur, "tasks", "registry.json"), "utf8")).tasks || {};
    for (const [n, t] of Object.entries<any>(tasks)) {
      // 非 macOS：plist 语义不适用，按 registry 记录的 backend 验真实载体
      // （crontab `# dia-job:<name>` 标记 / systemd unit 在位）
      if (process.platform !== "darwin") {
        const backend = String(t?.backend || "cron");
        if (String(t?.type || "periodic") === "periodic" && process.env.DIA_JOB_NO_LAUNCHD !== "1" && !observer.carrierPresent({ ...t, backend }, n)) {
          return { name, status: "warn", detail: `任务 ${n} 已注册但调度载体缺失（${backend}）；修复：dia collab enable` };
        }
        continue;
      }
      const label = String(t?.label || `local.dia-job-${n}`);
      const plist = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
      if (!existsSync(plist)) {
        // 注册在但 plist 缺失 = 「以为在跑、其实不会跑」（常因另一根 uninstall 误删）；
        // 只看 periodic（service 型走别的手工/接管路径，label 不一定等于 plist 名）
        if (String(t?.type || "periodic") === "periodic" && process.platform === "darwin" && process.env.DIA_JOB_NO_LAUNCHD !== "1") {
          return { name, status: "warn", detail: `任务 ${n} 已注册但 plist 缺失；修复：dia collab enable` };
        }
        continue;
      }
      const xml = readFileSync(plist, "utf8");
      const m = xml.match(/<key>ProgramArguments<\/key><array><string>[^<]*<\/string><string>([^<]*)<\/string>/);
      const legacyHit = m ? legacyRoots.find((l) => m[1].startsWith(join(l, "tasks") + "/")) : undefined;
      if (legacyHit) {
        return { name, status: "fail", detail: `launchd 正在跑旧根脚本（${n} → ${m[1]}）；修复：dia job migrate --from ${legacyHit}` };
      }
      if (m && job.isEphemeralPath(m[1])) {
        return { name, status: "fail", detail: `launchd 指向临时路径（${n} → ${m[1]}，疑似测试污染）；修复：dia collab enable 重注册` };
      }
    }
  } catch { /* 无 registry / 非 mac 忽略 */ }
  let legacyCount = 0, legacyPath = "";
  for (const l of legacyRoots) {
    if (resolve(l) === resolve(cur)) continue;
    try {
      const n = Object.keys(JSON.parse(readFileSync(join(l, "tasks", "registry.json"), "utf8")).tasks || {}).length;
      if (n) { legacyCount = n; legacyPath = l; break; }
    } catch { /* none */ }
  }
  if (legacyCount) {
    return { name, status: "warn", detail: `旧 job 根仍有 ${legacyCount} 个注册：${legacyPath}（迁移：dia job migrate --from ${legacyPath} --dry-run）` };
  }
  const pin = job.readJobPin();
  if (pin && resolve(pin.root) !== resolve(cur)) {
    return { name, status: "warn", detail: `落钉根 ${pin.root} 与当前解析 ${cur} 不一致；修复：删 ${job.jobPinFile()} 或对其环境变量` };
  }
  return { name, status: "ok", detail: `根 ${cur}（source=${source}${pin ? "，已落钉" : ""}）` };
}

/** collab.inbox：有未读但本机 24h 没跑过 `dia msg inbox`（对应「两天没 in」的事故形态）。 */
function collabInboxCheck(): Check {
  const name = "collab.inbox";
  try {
    const st = collab.messageStats({});
    if (!st.backlog.count) return { name, status: "ok", detail: "无未读积压" };
    const since = Date.now() - 24 * 3600_000;
    const reads = msgEvents.readAll().filter((e) => (e.event === "read.observed" || e.event === "inbox.checked") && Date.parse(e.ts) >= since);
    if (reads.length) return { name, status: "ok", detail: `backlog=${st.backlog.count}，24h 内有 ${reads.length} 次读取` };
    return { name, status: "warn", detail: `backlog=${st.backlog.count}（最早 ${Math.round(st.backlog.oldest_age_ms / 3600000)}h）且 24h 无任何读取；开工先 \`dia msg inbox --unread\`` };
  } catch { return { name, status: "ok", detail: "collab 未启用（跳过）" }; }
}

/** 仍躺在宿主收件箱、从未物化的 dia 消息（「发了但对方没跑」的聚合视图）。 */
function collabQueuedUnconsumedCheck(): Check {
  const name = "collab.queued_unconsumed";
  try {
    const r = exposeScan.countInboxResident();
    if (r.skipped === "sandbox" || r.skipped === "disabled") return { name, status: "ok", detail: `跳过（${r.skipped}）` };
    if (r.skipped) return { name, status: "warn", detail: `探测降级：${r.skipped}` };
    if (!r.count) return { name, status: "ok", detail: "没有滞留在宿主收件箱的消息" };
    return { name, status: "warn", detail: `${r.count} 条仍在宿主收件箱（未物化）；\`dia msg probe --json\` 看清单` };
  } catch (e: any) {
    return { name, status: "warn", detail: `探测异常：${e?.message || e}` };
  }
}

/** opencode-api 首投（attempt=1）里不算「通道故障」的失败码：
 *  · E_API_BUSY：接收方忙（409）是正常背压，不是通道坏；
 *  · E_API_OFF：主动急停（DIA_MSG_OPENCODE_API=off）；
 *  · E_NO_CHANNEL：通道不适用（非 ses_* / 非 opencode host）。 */
const API_FIRST_ATTEMPT_EXCLUDED = new Set(["E_API_BUSY", "E_API_OFF", "E_NO_CHANNEL"]);

/**
 * collab.api_first_attempt：opencode-api **首投**（attempt=1）健康度。
 *
 * 数据源：`<diaRoot>/collab/log/deliver-YYYYMMDD.jsonl`（`logApiDelivery` 的按天 JSONL；按 **UTC 文件名日期** 分账，
 * 不看 mtime）。读最近 7 个 UTC 日文件做背景统计，**告警只看最近 24h**（避免历史失败把已修好的机器持续拉红）。
 * 判定（最近 24h 内 attempt=1 行）：
 *  · 硬配置错误 `E_API_SPAWN`（opencode 找不到 / 发送进程 PATH 缺）→ 出现 ≥1 次即 warn（不被成功率稀释）；
 *  · 软失败（`E_API_BUSY` / `E_API_OFF` / `E_NO_CHANNEL` 不计失败）：可控样本 n≥5 且 ok 率 < 80% → warn；
 *  · 样本 1–4 且有失败 → ok（样本不足），detail 仍写明；0 样本 → ok 并给近 7d 背景。
 * 为什么放 doctor：`msg-upkeep` 的 job verdict 只看 exit 0（`dia msg upkeep` 恒 return 0），首投全 `E_API_SPAWN`
 * 也照样绿（2026-12-28~31 实测事故：dws-hub 服务 PATH 缺 opencode，attempt-1 90+ 条全挂、无人看到）。
 * 只覆盖 opencode-api 通道（其它通道不写该 JSONL）；`--core` 会排除所有 `collab*` check。
 */
export function apiFirstAttemptCheck(opts: { root?: string; now?: Date } = {}): Check {
  const name = "collab.api_first_attempt";
  try { if (!defaultMsg.status(undefined).enabled) return { name, status: "ok", detail: "dia-msg 未启用（跳过）" }; } catch { /* ignore */ }
  const root = opts.root ?? paths.diaHome();
  const nowMs = (opts.now ?? new Date()).getTime();
  const dir = join(root, "collab", "log");
  const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
  const todayUtc = utcDay(nowMs);
  const cutoffUtc = utcDay(nowMs - 6 * 86400_000);
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^deliver-\d{8}\.jsonl$/.test(f)); } catch { files = []; }
  const rows: { ts: number | null; ok: boolean; code: string }[] = [];
  let badLines = 0;
  const readErrs: string[] = [];
  for (const f of files) {
    const d = f.slice(8, 16);
    if (d < cutoffUtc || d > todayUtc) continue;
    let txt = "";
    try { txt = readFileSync(join(dir, f), "utf8"); } catch { readErrs.push(f); continue; }
    for (const line of txt.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      let row: any;
      try { row = JSON.parse(t); } catch { badLines++; continue; }
      if (!row || typeof row !== "object" || row.attempt !== 1) continue;
      const ok = row.ok === true;
      const code = typeof row.code === "string" ? row.code : (ok ? "" : "E_UNKNOWN");
      const tsN = typeof row.ts === "string" ? Date.parse(row.ts) : NaN;
      rows.push({ ts: Number.isFinite(tsN) ? tsN : null, ok, code });
    }
  }
  if (!rows.length && readErrs.length) {
    return { name, status: "warn", detail: `投递日志读取失败：${readErrs.slice(0, 3).join("、")}${readErrs.length > 3 ? " …" : ""}（检查 ${dir} 权限）` };
  }
  const WINDOW = 24 * 3600_000;
  const recent = rows.filter((r) => r.ts !== null && r.ts > nowMs - WINDOW && r.ts <= nowMs);
  const recentEff = recent.filter((r) => r.ok || !API_FIRST_ATTEMPT_EXCLUDED.has(r.code));
  const n = recentEff.length;
  const minN = Math.max(1, Number(process.env.DIA_API_FIRST_ATTEMPT_MIN || 5) || 5);
  const okN = recentEff.filter((r) => r.ok).length;
  const hard = recent.filter((r) => !r.ok && r.code === "E_API_SPAWN");
  const tally = (codes: string[]) => {
    const m = new Map<string, number>();
    for (const c of codes) m.set(c, (m.get(c) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const failTop = tally(recentEff.filter((r) => !r.ok).map((r) => r.code));
  const topStr = (xs: [string, number][]) => xs.slice(0, 3).map(([c, k]) => `${c} ${k}`).join("、");
  const bgOk = rows.filter((r) => r.ok).length;
  const bgHard = rows.filter((r) => !r.ok && r.code === "E_API_SPAWN").length;
  const bg = rows.length ? `近7d 首投 ${bgOk}/${rows.length}${bgHard ? `（含 E_API_SPAWN ${bgHard}）` : ""}` : "";
  const notes = [
    badLines ? `损坏行 ${badLines} 已忽略` : "",
    readErrs.length ? `读取失败 ${readErrs.length} 个文件` : "",
  ].filter(Boolean).join("；");
  const suffix = notes ? `（${notes}）` : "";
  const fmtTs = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + "Z";
  if (hard.length) {
    const latest = Math.max(...hard.map((r) => r.ts as number));
    return {
      name, status: "warn",
      detail: `最近24h opencode-api 首投出现硬错误 E_API_SPAWN ${hard.length} 次（首投 ok ${okN}/${n}，最近 ${fmtTs(latest)}）${bg ? `；${bg}` : ""}${suffix}；`
        + `修复：检查**发送进程**的 PATH 与 opencode 解析（DIA_MSG_API_BIN、~/.opencode/bin），定时/服务用 dia collab enable 重装；诊断 dia msg trace <id>`,
    };
  }
  if (n >= minN && okN * 5 < n * 4) {
    return {
      name, status: "warn",
      detail: `最近24h opencode-api 首投成功率 ${okN}/${n}（<80%${failTop.length ? `，失败：${topStr(failTop)}` : ""}）${suffix}；诊断 dia msg trace <id> / dia msg status <id>`,
    };
  }
  if (!n) {
    return { name, status: "ok", detail: `最近24h 无 opencode-api 首投样本${bg ? `（${bg}）` : ""}${suffix}` };
  }
  if (okN < n) {
    return {
      name, status: "ok",
      detail: `最近24h opencode-api 首投 ${okN}/${n}（样本不足${n < minN ? `（<${minN}）` : "但≥80%"}${failTop.length ? `，失败 ${topStr(failTop)}` : ""}）${suffix}`,
    };
  }
  return { name, status: "ok", detail: `最近24h opencode-api 首投 ${okN}/${n} 全成功${suffix}` };
}

/** exposed 扫描探针：DB 缺失/查询失败要显式可见（否则 exposed 永远 0 却不报警）。 */
function collabExposeScanCheck(): Check {
  const name = "collab.expose_scan";
  try {
    const r = exposeScan.scanExposed();
    if (r.skipped === "sandbox" || r.skipped === "disabled") return { name, status: "ok", detail: `跳过（${r.skipped}）` };
    if (r.skipped) return { name, status: "warn", detail: `扫描未生效：${r.skipped}` };
    return { name, status: "ok", detail: `扫描 ${r.scanned_sessions} 个会话，标记 ${r.marked} 条 exposed` };
  } catch (e: any) {
    return { name, status: "warn", detail: `扫描异常：${e?.message || e}` };
  }
}

/** 认领后一直没 close/reply：ack=认领之后新增的「在办但没结」集合。 */
function collabClaimedCheck(): Check {
  const name = "collab.claimed";
  try { if (!defaultMsg.status(undefined).enabled) return { name, status: "ok", detail: "dia-msg 未启用（跳过）" }; } catch { /* ignore */ }
  const st = collab.claimedNotClosed({});
  const holdH = Math.round(Number(process.env.DIA_MSG_ACK_HOLD_MS || 4 * 3600_000) / 3_600_000);
  if (!st.count) return { name, status: "ok", detail: "没有「认领未完结」的消息" };
  const oldestH = (st.oldest_age_ms / 3_600_000).toFixed(1);
  return {
    name,
    status: "warn",
    detail: `${st.count} 条已认领未 close/reply（最老 ${oldestH}h，hold=${holdH}h）；\`dia msg stale\` 看清单`,
  };
}

/** 「卡住」比「没人读」更具体：入队/创建超过阈值仍未消费（2026-12-04 用户报的「回执照像草稿」）。 */
function collabStaleCheck(): Check {
  const name = "collab.stale";
  try { if (!defaultMsg.status(undefined).enabled) return { name, status: "ok", detail: "dia-msg 未启用（跳过）" }; } catch { /* ignore */ }
  const st = collab.stalePending({});
  const mins = Math.round(st.limit_ms / 60_000);
  if (!st.count) return { name, status: "ok", detail: `无超过 ${mins} 分钟未处理的消息` };
  const oldestH = (st.oldest_age_ms / 3_600_000).toFixed(1);
  return {
    name,
    status: "warn",
    detail: `${st.count} 条超过 ${mins} 分钟未处理（最老 ${oldestH}h）；\`dia msg stale\` 看清单，\`dia msg retry\` 催投`,
  };
}

function bootstrapCheck(): Check {
  const stamp = defaultMsg.readStamp();
  const pkg = defaultMsg.pkgVersion();
  if (!stamp) return { name: "bootstrap", status: "warn", detail: "内置能力尚未装配（修复：dia postinstall；或安装时允许脚本 --allow-scripts=@minonl/dia）" };
  if (stamp.pkg !== pkg) {
    return { name: "bootstrap", status: "warn", detail: `内置能力可能过期：自举戳 pkg=${stamp.pkg}，当前 ${pkg}；修复：dia postinstall` };
  }
  return { name: "bootstrap", status: "ok", detail: `内置能力已装配（pkg=${pkg}，kit=${stamp.kit ?? "-"}）` };
}

function defaultBehaviorCheck(): Check {
  let st: defaultCollab.CollabStatus;
  try { st = defaultCollab.status(); } catch (e: any) {
    return { name: "default-behavior", status: "warn", detail: `状态读取失败：${e?.message || e}；修复：dia postinstall` };
  }
  if (st.kit_installed && st.instructions_installed) {
    return { name: "default-behavior", status: "ok", detail: `clean-slice@${st.kit_installed} · ${st.instructions_path}` };
  }
  if (!st.auto) return { name: "default-behavior", status: "ok", detail: "非默认数据根（跳过）" };
  return {
    name: "default-behavior",
    status: "warn",
    detail: `默认协作行为未装配（kit=${st.kit_installed ?? "未装"}，instructions=${st.instructions_installed ? "已写" : "缺失"}）；修复：dia postinstall`,
  };
}

function describeStale(st: IndexStatus): string {
  const diff = st.added + st.removed + st.changed;
  const parts = [st.added ? `新增 ${st.added}` : "", st.removed ? `删除 ${st.removed}` : "", st.changed ? `修改 ${st.changed}` : ""].filter(Boolean);
  const behind = diff ? `落后 ${diff} 篇（${parts.join(" / ")}）` : st.contentOnly ? "内容已变更（同一秒内改动，mtime 未变）" : "已落后";
  return `索引${behind}：索引 ${st.indexed} 篇 → 磁盘 ${st.scanned} 篇`;
}

/**
 * 知识索引新鲜度（三态）：
 *   目录缺失 → fail（persona 声明了知识根却没有，是真问题）
 *   索引缺失 / 落后 / 属于别的知识根 → warn（运行时 `dia kb query` 会自动重建，不该判红）
 *   索引一致 → ok
 * 判定复用 packages/kb 的 `indexStatus`（与 `assertIndex` 同口径），doctor 不自己再扫一遍。
 */
async function knowledgeCheck(id: string, prefix: string, root: string): Promise<Check> {
  const name = `${prefix}knowledge`;
  if (!existsSync(root)) return { name, status: "fail", detail: root };
  const rebuild = `dia kb index --persona ${quoteArg(id)}`;
  let st: IndexStatus;
  try { st = await indexStatus(root); }
  catch (e: any) { return { name, status: "warn", detail: `${root}（索引不可读：${e?.message || String(e)}；重建：${rebuild}）` }; }
  if (st.state === "ok") return { name, status: "ok", detail: `${root}（索引 ${st.indexed} 篇，已是最新）` };
  if (st.state === "missing") {
    // persona 装/切换后会自动建；这里只提示，不要求人手动跑（派生物原则）
    return { name, status: "warn", detail: `${root}（索引未建：首次检索或下次 persona 装/切换会自动建；也可运行 ${rebuild}）` };
  }
  const why = st.state === "foreign" ? `索引属于其它知识根（${st.db}）` : describeStale(st);
  return { name, status: "warn", detail: `${root}（${why}；重建：${rebuild}）` };
}

/**
 * 单个 persona 的作用域检查。`prefix` 用于多 persona 场景区分条目（如 `dabo.persona`）。
 * 显式指定了不存在的 persona ⇒ 只报 scope fail，不再顺手报「未安装任何 persona」（旧行为会自相矛盾）。
 */

/**
 * 未认领积压：`<data_root>/inbox` 里超过 N 天没被处理的文件。
 * 只读；inbox 不存在时返回 null（该 persona 不适用）。
 * 阈值可用 `DIA_INBOX_DAYS` 覆盖，默认 7 天。
 */
export function inboxBacklog(sc: { dataRoot?: string }, now = Date.now()): Check | null {
  const root = sc.dataRoot;
  if (!root) return null;
  const dir = join(root, "inbox");
  let names: string[];
  try { names = readdirSync(dir).filter((f) => !f.startsWith(".")); } catch { return null; }
  const days = Math.max(1, Number(process.env.DIA_INBOX_DAYS || 7));
  const limit = days * 24 * 3600 * 1000;
  const stale: { name: string; age: number }[] = [];
  let files = 0;
  for (const f of names) {
    try {
      const st = statSync(join(dir, f));
      if (!st.isFile()) continue;
      files++;
      const age = now - st.mtimeMs;
      if (age > limit) stale.push({ name: f, age });
    } catch { /* 单个文件读不到就跳过 */ }
  }
  if (!stale.length) return { name: "", status: "ok", detail: `${files} 个文件，无超过 ${days} 天的积压` };
  stale.sort((a, b) => b.age - a.age);
  const shown = stale.slice(0, 3).map((x) => `${x.name}（${Math.floor(x.age / 86400000)} 天）`);
  const more = stale.length > shown.length ? ` 等 ${stale.length} 份` : "";
  return {
    name: "",
    status: "warn",
    detail: `未认领 ${stale.length} 份：${shown.join("、")}${more}；处理方式：认领写回或移出 inbox（阈值 DIA_INBOX_DAYS=${days}）`,
  };
}

/**
 * claim 过期：`<persona>/core/knowledge/ledger/ledger.jsonl` 里 `review_by` 已过期的条目。
 * 只读；文件不存在时返回 null。已作废（`void`/`superseded`）的行不计。
 */
export function claimsExpired(sc: { dir: string; id?: string; dataRoot?: string }, now = new Date()): Check | null {
  // 优先读 persona 的**活的**台账（<data_root>/repos/<id>/…），
  // 回落到已安装快照（<persona dir>/…）。快照可能落后，活仓才是事实源。
  const candidates = [
    sc.dataRoot && sc.id ? join(sc.dataRoot, "repos", sc.id, "core", "knowledge", "ledger", "ledger.jsonl") : "",
    join(sc.dir, "core", "knowledge", "ledger", "ledger.jsonl"),
  ].filter(Boolean);
  const ledger = candidates.find((p) => existsSync(p));
  if (!ledger) return null;
  const today = now.toISOString().slice(0, 10);
  // 台账是**事件流**：同一条 claim 有 define + 多次 transition。
  // 必须按 id 折叠（后者覆盖前者的 state / review_by），不能逐行判定——
  // 否则 define 里的旧 review_by 会永远报过期（2026-11-30 实测：yan 已把 C-09/C-10
  // 顺延到 12-15、C-02 retired，逐行判定仍报 3 条过期）。
  type Folded = { id: string; state: string; review_by: string };
  const folded = new Map<string, Folded>();
  const RETIRED = new Set(["retired", "void", "dropped", "superseded"]);
  try {
    for (const line of readFileSync(ledger, "utf8").split("\n")) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      let row: any;
      try { row = JSON.parse(t); } catch { continue; }
      const id = typeof row?.id === "string" ? row.id : "";
      if (!id) continue;
      const prev = folded.get(id) ?? { id, state: "active", review_by: "" };
      const state = row?.type === "void" ? "void"
        : typeof row?.to === "string" ? row.to
        : typeof row?.status === "string" ? row.status
        : row?.superseded === true ? "superseded" : prev.state;
      const rb = typeof row?.review_by === "string" ? row.review_by
        : typeof row?.review?.review_by === "string" ? row.review.review_by : "";
      folded.set(id, { id, state, review_by: rb || prev.review_by });
    }
  } catch (e: any) {
    return { name: "", status: "warn", detail: `ledger 读取失败：${e?.message || String(e)}` };
  }
  const live = [...folded.values()].filter((c) => !RETIRED.has(c.state) && c.review_by);
  const total = live.length;
  const expired = live.filter((c) => c.review_by < today);
  if (!expired.length) return { name: "", status: "ok", detail: `${total} 条 claim 未过期` };
  expired.sort((a, b) => a.review_by.localeCompare(b.review_by));
  const shown = expired.slice(0, 3).map((x) => `${x.id}@${x.review_by}`);
  const more = expired.length > shown.length ? ` 等 ${expired.length} 条` : "";
  return {
    name: "",
    status: "warn",
    detail: `claim 过期 ${expired.length} 条：${shown.join("、")}${more}；修复：复核后追加 verdict 或 supersede`,
  };
}

async function personaChecks(id: string, prefix: string, shared: Map<string, { check: Check; id: string }>): Promise<Check[]> {
  const checks: Check[] = [];
  let sc: scope.Scope | null = null;
  try { sc = scope.current(id); }
  catch (e: any) { checks.push({ name: "scope", status: "fail", detail: e?.message || String(e) }); }
  if (!sc) return checks;

  const eff = active.effective(sc.id);
  checks.push({
    name: `${prefix}persona`,
    status: "ok",
    detail: `${sc.id}@${sc.version}（生效来源：${eff?.source === "active" ? "active 指针" : "最新安装"}）`,
  });
  try {
    const v = persona.verify(sc.id, sc.version);
    checks.push({ name: `${prefix}persona.verify`, status: v.ok ? "ok" : "fail", detail: v.ok ? "内容哈希一致" : (v.issues[0] ?? "drift") });
  } catch (e: any) { checks.push({ name: `${prefix}persona.verify`, status: "fail", detail: e?.message }); }

  // 渲染产物（宿主侧）只读比对：语义与 persona.verify 分工明确——
  //   verify 判「persona 内容完整性 / 归属」（真问题 → fail）；
  //   render 判「宿主侧产物是否被手改 / 丢失」（可被 `dia persona render` 修好 → warn，不改变退出码语义）。
  // 未安装 / 无 lock / 宿主不支持时降级为 skip（status ok + detail 前缀），不拉红。
  try {
    const rep = persona.renderDrift(sc.id);
    if (rep.skipped) {
      checks.push({ name: `${prefix}persona.render`, status: "ok", detail: `跳过：${rep.skipped}` });
    } else if (!rep.drift.length) {
      checks.push({ name: `${prefix}persona.render`, status: "ok", detail: `宿主产物与 ${rep.id}@${rep.version} 一致` });
    } else {
      const shown = rep.drift.slice(0, 3).map((d) => `${d.action}: ${d.path}`);
      const more = rep.drift.length > shown.length ? `（共 ${rep.drift.length} 处）` : "";
      checks.push({
        name: `${prefix}persona.render`,
        status: "warn",
        detail: `${shown.join("; ")}${more}；修复：dia persona render ${quoteArg(rep.id)}`,
      });
    }
  } catch (e: any) {
    checks.push({ name: `${prefix}persona.render`, status: "ok", detail: `跳过（${e?.message || String(e)}）` });
  }

  // 未认领积压与 claim 过期：只读告警，不改变退出码语义（fail 仍只留给真问题）。
  for (const [suffix, fn] of [["inbox", inboxBacklog], ["claims", claimsExpired]] as const) {
    const c = fn(sc as any);
    if (c) checks.push({ ...c, name: `${prefix}persona.${suffix}` });
  }

  // access 能力（0.2.0+）：源声明了 access，但当前安装版本/ lock 没有合成记录 ⇒ 需要 persona update/render。
  // 只读，不改任何东西；解析失败交给 verify/render 报，不重复刷屏。
  try {
    const lock = JSON.parse(readFileSync(join(sc.dir, "dia.lock"), "utf8"));
    const installed = JSON.parse(readFileSync(join(sc.dir, "dia.json"), "utf8"));
    const lockAccess = lock.access?.declared === true;
    let upstream: any = null;
    const src = typeof lock.source === "string" ? lock.source : "";
    if (src && existsSync(src) && statSync(src).isDirectory() && existsSync(join(src, "dia.json"))) {
      try { upstream = JSON.parse(readFileSync(join(src, "dia.json"), "utf8")); } catch { /* 源坏不阻断 */ }
    }
    const installedAccess = installed.access !== undefined;
    const upstreamAccess = upstream?.access !== undefined;
    if ((installedAccess || upstreamAccess) && !lockAccess) {
      checks.push({
        name: `${prefix}persona.access`, status: "warn",
        detail: `源声明 access，但当前安装版本没合成；运行 dia persona update ${quoteArg(sc.id)}（或 render）启用`,
      });
    } else if (lockAccess && !installedAccess && upstream && !upstreamAccess) {
      checks.push({
        name: `${prefix}persona.access`, status: "warn",
        detail: `lock 记录 access，但源已移除；重渲染会移除合成规则（dia persona render ${quoteArg(sc.id)}）`,
      });
    } else if (lockAccess) {
      checks.push({
        name: `${prefix}persona.access`, status: "ok",
        detail: `已合成 ${lock.access.added ?? 0} 条（跳过 ${lock.access.skipped ?? 0}）`,
      });
    }
  } catch { /* 坏 lock/manifest 已由 verify/render 报 */ }

  // kit 校验
  // 只校验该 persona 引用的 kit；未引用的“孤儿 kit”不拖红（它们不属于这个 persona）
  let refs: { id: string; version: string; range?: string }[] = [];
  try { refs = JSON.parse(readFileSync(join(sc.dir, "dia.lock"), "utf8")).kits ?? []; } catch { refs = []; }
  if (!refs.length) checks.push({ name: `${prefix}kits`, status: "ok", detail: "无独立 kit（内容由 persona 自带）" });
  for (const k of refs) {
    try {
      const r = kit.verify(k.id, k.version);
      const rangeOk = !k.range || kit.satisfies(k.version, k.range);
      checks.push({ name: `${prefix}kit:${k.id}@${k.version}`, status: r.ok && rangeOk ? "ok" : "fail",
        detail: !rangeOk ? `版本 ${k.version} 不满足 persona 要求 ${k.range}` : (r.ok ? "一致" : r.drift.join("; ")) });
    } catch (e: any) {
      checks.push({ name: `${prefix}kit:${k.id}@${k.version}`, status: "fail", detail: e?.message });
    }
  }

  // 知识根可读 + 索引是否落后
  if (sc.knowledgeRoot) {
    const key = resolve(sc.knowledgeRoot);
    const hit = shared.get(key);
    if (hit) {
      // 多 persona 共享同一知识根（典型：同一个 kit）：只算一次，避免同一问题刷屏
      checks.push({ ...hit.check, name: `${prefix}knowledge`, detail: `${hit.check.detail}（与 ${hit.id} 共享知识根）` });
    } else {
      const c = await knowledgeCheck(id, prefix, sc.knowledgeRoot);
      shared.set(key, { check: c, id });
      checks.push(c);
    }
  }

  // 宿主 dsh 的 preset 自检（dsh 不装 / 没渲染 profile 时跳过）
  const profiles = process.env.DIA_DSH_PROFILES_DIR || join(home(), ".dsh", "profiles");
  const preset = dsh.checkPreset(sc.id, join(profiles, sc.id));
  checks.push({
    name: `${prefix}dsh.preset`,
    status: preset.issues.length ? "fail" : "ok",
    detail: preset.issues[0] ?? preset.skipped ?? "preset 插件配置可加载",
  });
  return checks;
}

/** 已 adopt 仓的钩子是**生成副本**：dia 升级后不会自动刷新（simple-git-hooks RC 走 live guard，不受影响）。 */
export function wtHookCheck(): Check {
  const name = "wt.hook";
  try {
    const cwd = process.cwd();
    const commonRaw = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const common = resolve(cwd, commonRaw);
    const cfgFile = join(common, "dia", "config.json");
    if (!existsSync(cfgFile)) {
      return { name, status: "ok", detail: "当前目录未 adopt（跳过）" };
    }
    let cfg: any = {};
    try { cfg = JSON.parse(readFileSync(cfgFile, "utf8")); } catch { /* 坏 config 走下方兜底 */ }
    if (String(cfg?.hooksManager || "") === "simple-git-hooks") {
      // 守卫经 SIMPLE_GIT_HOOKS_RC 注入（live guard：每次调用 dia wt guard，跟随 dia 版本，不存在副本过期问题）
      const rc = join(paths.diaHome(), "hooks", "simple-git-hooks-rc.sh");
      const rcOk = existsSync(rc) && /dia\s+wt\s+guard/.test(readFileSync(rc, "utf8"));
      const shellCandidates = [join(home(), ".zshenv"), process.env.DIA_WT_SHELL_RC || ""].filter(Boolean);
      const exportOk = shellCandidates.some((p) => {
        try { return existsSync(p) && /SIMPLE_GIT_HOOKS_RC/.test(readFileSync(p, "utf8")); } catch { return false; }
      });
      if (rcOk && exportOk) {
        return { name, status: "ok", detail: `simple-git-hooks → SIMPLE_GIT_HOOKS_RC 注入（live guard，跟随 dia 版本）` };
      }
      return {
        name, status: "warn",
        detail: `simple-git-hooks 守卫未生效（RC=${rcOk ? "ok" : "缺失"}，shell export=${exportOk ? "ok" : "缺失"}）；修复：dia wt adopt . --apply`,
      };
    }
    const wt = join(paths.installDir(), "packages/wt/bin/dia-wt");
    const want = existsSync(wt)
      ? (readFileSync(wt, "utf8").match(/^DIA_WT_GUARD_VERSION=(\d+)/m)?.[1] ?? "")
      : "";
    if (!want) return { name, status: "warn", detail: "读不到 dia-wt 模板版本（npm 包不完整？dia postinstall）" };
    const hook = join(common, "dia", "hooks", "pre-push");
    const have = existsSync(hook)
      ? (readFileSync(hook, "utf8").match(/^# dia-wt guard-version: (\d+)/m)?.[1] ?? "")
      : "";
    if (have !== want) {
      return { name, status: "warn", detail: `钩子模板 ${have || "无标记"} != ${want}；修复：dia wt adopt . --apply` };
    }
    return { name, status: "ok", detail: `钩子模板 ${want}` };
  } catch {
    return { name, status: "ok", detail: "当前目录不是 git 仓（跳过）" };
  }
}

export async function run(opts: { persona?: string; core?: boolean } = {}): Promise<{
  persona: string | null;
  personas: string[];
  checks: Check[];
  verdict: "ok" | "warn" | "fail";
}> {
  let checks: Check[] = [];
  const explicit = opts.persona || process.env.DIA_PERSONA;

  // 不指定 persona：装了多个就**逐个自检**（旧行为是整体 fail，等于多 persona 机器上 doctor 不可用）。
  let ids: string[] = [];
  if (explicit) ids = [explicit];
  else {
    try {
      const s = scope.current();
      if (s) ids = [s.id];
    } catch { ids = scope.installedPersonas(); }
  }

  if (!ids.length) {
    checks.push({ name: "persona", status: "warn", detail: "未安装任何 persona（dia persona add …）" });
  }

  const multi = ids.length > 1;
  const shared = new Map<string, { check: Check; id: string }>();
  let primary: scope.Scope | null = null;
  for (const id of ids) {
    checks.push(...(await personaChecks(id, multi ? `${id}.` : "", shared)));
    if (!primary) { try { primary = scope.current(id); } catch { /* scope 检查里已报 */ } }
  }

  // 默认 agent 只是**信息项**：dia 的契约就是「只新增、不改默认」，
  // 因此默认指向别处（或未设置）都不算不健康——不要越界替用户判红。
  try {
    const d = persona.showDefaultAgent({ host: "opencode" });
    checks.push({
      name: "default_agent",
      status: "ok",
      detail: d.current
        ? `当前 ${d.current}${primary && d.current !== primary.id ? "（dia 不自动切换）" : ""}`
        : "未设置（dia 不自动设置）",
    });
  } catch (e: any) { checks.push({ name: "default_agent", status: "warn", detail: e?.message }); }

  checks.push(...depsChecks());
  checks.push(...platformChecks());

  const install = paths.installDir();
  checks.push({
    name: "paths",
    status: install === paths.diaHome() ? "warn" : "ok",
    detail: `install=${install} data=${paths.diaHome()}${install === paths.diaHome() ? "（安装物与数据同根）" : ""}`,
  });
  checks.push(installShadowCheck());
  checks.push(bootstrapCheck());
  checks.push(defaultBehaviorCheck());
  checks.push(jobRootCheck());
  checks.push(jobCopyCheck());
  checks.push(jobHealthCheck());
  checks.push(collabInboxCheck());
  checks.push(collabStaleCheck());
  checks.push(collabClaimedCheck());
  checks.push(collabExposeScanCheck());
  checks.push(collabQueuedUnconsumedCheck());
  checks.push(apiFirstAttemptCheck());

  const wt = join(install, "packages/wt/bin/dia-wt");
  checks.push({ name: "wt", status: existsSync(wt) ? "ok" : "warn", detail: existsSync(wt) ? wt : "dia wt 未安装（npm 包不完整？npm i -g @minonl/dia@latest 重装）" });

  checks.push(collabObserverCheck());
  checks.push(collabUpkeepCheck());
  checks.push(wtHookCheck());

  const jobRoot = job.jobRootResolved();
  checks.push({
    name: "job",
    status: existsSync(jobRoot) ? "ok" : "warn",
    detail: `${jobRoot}${existsSync(jobRoot) ? "" : "（未创建；dia job install 首次运行会建）"}`,
  });

  // --core：只判「升级/配置是否到位」，把定时任务与协作面排除（它们有自己的健康口径）
  if (opts.core) checks = checks.filter((c) => !c.name.startsWith("job") && !c.name.startsWith("collab"));
  const verdict = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "ok";
  return { persona: ids.length === 1 ? ids[0] : null, personas: ids, checks, verdict };
}
