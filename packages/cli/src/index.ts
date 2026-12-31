import { buildIndex, search, lint, getDoc, resolveKbPath, indexStatus } from "@dia/kb";
import { ingest, readGitUpdates } from "../../../src/ingest.ts";
import * as audit from "../../../src/audit.ts";
import * as freeze from "../../../src/freeze.ts";
import { runWrapped } from "../../../src/run.ts";
import { countCalls } from "../../../src/runtime.ts";
import { resumeCard } from "../../../src/resume.ts";
import * as persona from "../../../src/persona.ts";
import * as collab from "../../../src/collab.ts";
import * as exposeScan from "../../../src/expose-scan.ts";
import * as msgProbe from "../../../src/expose-scan.ts";
import * as claims from "../../../src/claims.ts";
import * as graph from "../../../src/graph.ts";
import * as graphTui from "../../../src/graph-tui.ts";
import * as graphHtml from "../../../src/graph-html/render.ts";
import * as plan from "../../../src/plan.ts";
import * as msgPriority from "../../../src/msg-priority.ts";
import * as observer from "../../../src/observer.ts";
import * as seats from "../../../src/seats.ts";
import { wbCli, beatCli } from "./wb-cli.ts";
import { routeMsgRetry, routeMsgSend, routeGroupCli } from "./route-cli.ts";
import { buildNext } from "../../../src/graph-next.ts";
import * as defaultMsg from "../../../src/default-msg.ts";
import * as defaultCollab from "../../../src/default-collab.ts";
import * as msgEvents from "../../../src/msg-events.ts";
import * as msgImport from "../../../src/msg-import.ts";
import * as msgDsh from "../../../src/msg-dsh.ts";
import * as paths from "../../../src/paths.ts";
import * as agents from "../../../src/agents.ts";
import * as tmux from "../../../src/tmux.ts";
import * as msgAcp from "../../../src/msg-acp.ts";
import * as kit from "../../../src/kit.ts";
import * as scope from "../../../src/scope.ts";
import * as active from "../../../src/active.ts";
import * as doctor from "../../../src/doctor.ts";
import * as envx from "../../../src/env.ts";
import * as bw from "../../../src/bw.ts";
import * as deps from "../../../src/deps.ts";
import * as cache from "../../../src/cache.ts";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, sep as pathSep } from "node:path";
import * as task from "../../../src/task.ts";
import * as team from "../../../src/team.ts";
import { loadPrices } from "../../../src/pricing.ts";
import { propose } from "../../../src/proposal.ts";
import { runJob, runJobCapture, jobRootResolved, refreshJobCopy } from "../../../src/job.ts";
import * as service from "../../../src/service.ts";
import { helpGate, helpRequested, renderHelp, warnUnknownFlags } from "./help.ts";
import { guideCli, capabilitiesCli } from "./guide.ts";
import { MSG_HELP } from "./msg-help.ts";

function out(s: string) { process.stdout.write(s + "\n"); }
function err(s: string) { process.stderr.write(s + "\n"); }

/** 版本号以 package.json 为准；dev（src）与 npm/install（dist）两种层级都兼容。 */
function cliVersion(): string {
  const candidates = [
    new URL("../../../package.json", import.meta.url),
    new URL("../package.json", import.meta.url),
  ];
  for (const u of candidates) {
    try { return String(JSON.parse(readFileSync(u, "utf8")).version || "0.0.0"); } catch { /* next */ }
  }
  return "0.0.0";
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function has(args: string[], name: string): boolean { return args.includes(name); }
/** 取某个 flag 的全部出现（如 \`--map\` 可重复）。 */
function flags(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name && i + 1 < args.length) out.push(args[i + 1]);
  return out;
}
function positional(args: string[], booleanFlags?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      // 布尔开关不吃下一个 token；未登记的 `--x` 仍按「取值」处理（保持原行为）
      const isBool = args[i] === "--auto-index" || booleanFlags?.has(args[i]);
      if (!args[i].includes("=") && !isBool) i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}
function safeScope(explicit?: string): scope.Scope | null {
  try { return scope.current(explicit); }
  catch (e: any) {
    // 显式指定却没装 → 必须报错；多 persona 未指定 → 退回无作用域
    if (String(e?.message || "").includes("not installed")) throw e;
    return null;
  }
}

function rootOf(args: string[]): string {
  const explicit = flag(args, "--root") || process.env.DIA_KB_ROOT;
  if (explicit) return explicit;
  const sc = safeScope(flag(args, "--persona"));
  if (sc?.knowledgeRoot) return sc.knowledgeRoot;
  return process.cwd();
}

/** 域命令委派：把 `<name> <args…>` 交给 persona 声明的可执行（argv 透传，exit code 原样）。 */
function delegatePersonaCommand(name: string, args: string[], opts: { onlyExternal?: boolean } = {}): number | null {
  const sc = safeScope(flag(args, "--persona"));
  if (!sc) return null;
  for (const k of sc.kits) {
    const c = k.commands.find((x) => x.name === name);
    if (!c) continue;
    const kroot = resolvePath(k.root);
    const entry = resolvePath(kroot, c.entry);
    // 命令入口必须在 persona/kit 根内：绝对路径或 ../ 穿越一律拒绝。
    if (entry !== kroot && !entry.startsWith(kroot + pathSep)) {
      err(`E_DELEGATE_SCOPE: ${name}: 入口越出 persona 根（${c.entry}）`);
      return 31;
    }
    // bash：直接把入口当可执行脚本调，**不注入命令名**（脚本自己解析子命令）。
    const isBash = c.runtime === "bash";
    const runtime = isBash ? "bash"
      : c.runtime === "node" ? "node"
      : c.runtime === "bun" ? "bun"
      : (typeof (globalThis as any).Bun !== "undefined" ? "bun" : "node");
    const argv = isBash ? [entry, ...args] : [entry, name, ...args];
    const env = { ...process.env, ...scope.scopeEnv(sc, c.env ?? {}) };
    // 写操作必须落在**源码仓**，不能写进生效快照（kb claims/baseline 支持 YAN_REPO_DIR）：
    // 快照被写 → persona.verify 哈希漂移（gaps.md:179 的反复假红）。
    try {
      const lock = JSON.parse(readFileSync(join(sc.dir, "dia.lock"), "utf8"));
      const src = String(lock.source || "");
      if (src && !src.startsWith("git+") && !/^https?:/.test(src)) env.YAN_REPO_DIR = resolvePath(src);
    } catch { /* 无 lock/无 source（git 安装）时保持原行为 */ }
    const r = spawnSync(runtime, argv, { stdio: "inherit", env });
    if (r.error) { err(`E_DELEGATE: ${name}: ${r.error.message}`); return 31; }
    return r.status ?? 1;
  }
  void opts;
  return null;
}

/** kb 子命令委派（`dia kb <sub>` 用）。 */
function delegateKb(sub: string, args: string[]): number | null {
  return delegatePersonaCommand(sub, args);
}

/** persona 声明的全部一级命令名（用于未知命令提示与 `dia cmd` 兜底）。 */
function personaCommandNames(): string[] {
  const sc = safeScope(undefined);
  if (!sc) return [];
  return sc.kits.flatMap((k) => k.commands.map((c) => c.name));
}

function help() {
  // 正文在 packages/cli/src/help.ts 的 HELP_TEXTS.root（逐字搬迁，输出与改造前一致）
  renderHelp("root");
}

async function kb(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const root = rootOf(args);
  const db = flag(args, "--db");
  if (sub === "index") {
    const res = await buildIndex(root, db);
    out(has(args, "--json") ? JSON.stringify(res) : `indexed ${res.docs} docs -> ${res.db} (${res.tokenizer})`);
    return 0;
  }
  if (sub === "search" || sub === "query") {
    const q = positional(args)[0];
    if (!q) { err("missing query"); return 2; }
    const rawLimit = flag(args, "--limit");
    const limit = rawLimit === undefined ? 10 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit <= 0) { err("--limit must be a positive integer"); return 2; }
    let rows;
    try {
      rows = await search(root, q, db, limit);
    } catch (e: any) {
      // 索引缺失或过期都自动重建（知识随 persona 更新，索引过期是常态，不该让用户手跑 index）
      const code = String(e?.code || "");
      // 显式 --root/--db 时保持「缺索引即报错」；persona 作用域下索引过期是常态 → 自动重建
      const scoped = !flag(args, "--root") && !process.env.DIA_KB_ROOT;
      if (has(args, "--auto-index") || scoped) {
        await buildIndex(root, db);
        rows = await search(root, q, db, limit);
      } else {
        throw e;
      }
    }
    // ── kit 聚合：已装 kit 的知识也参与检索（design: docs/kit-layer.md §3）──
    // --tag 过滤 kit（按 kit 清单 tags）；persona 自带 KB 始终参与
    const tagFilter = flag(args, "--tag");
    const rootsByPath = new Map<string, string>();
    let kitHits = 0;
    for (const k of kit.installed()) {
      if (tagFilter && !k.tags.includes(tagFilter)) continue;
      let kr: any[] = [];
      try {
        // kit 内容会随升级变化：索引不是 ok（缺失/过期/属主不符）就重建
        if ((await indexStatus(k.dir)).state !== "ok") await buildIndex(k.dir);
        kr = await search(k.dir, q, undefined, limit);
      } catch {
        try { await buildIndex(k.dir); kr = await search(k.dir, q, undefined, limit); } catch { kr = []; }
      }
      for (const h of kr) {
        rootsByPath.set(`${k.id}:${h.path}`, k.dir);
        rows.push({ ...h, path: `${k.id}:${h.path}`, source: `kit:${k.id}@${k.version}` } as any);
        kitHits++;
      }
    }
    // 合并策略：kit 命中至少保留一半名额，避免被 persona 结果按分数挤掉（否则"装了解析不到"）
    if (kitHits) {
      const kitRows = rows.filter((r: any) => r.source);
      const personaRows = rows.filter((r: any) => !r.source);
      const kitQuota = Math.min(kitRows.length, Math.max(1, Math.floor(limit / 2)));
      const picked = [...personaRows.slice(0, limit - kitQuota), ...kitRows.slice(0, kitQuota)];
      rows = picked.sort((a: any, b: any) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limit);
    }

    const full = sub === "query" && has(args, "--full");
    const bytes = sub === "query" && has(args, "--bytes");
    const enrich = rows.map((r: any) => {
      const item: any = { ...r };
      const rowRoot = rootsByPath.get(r.path) ?? root;
      const rowPath = r.source ? r.path.split(":").slice(1).join(":") : r.path;
      try {
        if (bytes) item.bytes = Buffer.byteLength(getDoc(rowRoot, rowPath), "utf8");
        if (full) item.text = getDoc(rowRoot, rowPath);
      } catch {
        item.stale_index = true;
        item.text = null;
        item.bytes = null;
      }
      return item;
    });
    if (has(args, "--json")) out(JSON.stringify(enrich));
    else for (const r of enrich) {
      out(`${r.source ? `[${r.source}] ` : ""}${r.path}\t${r.title}\n  ${r.snippet}`);
      if (r.bytes !== undefined) out(`  bytes ${r.bytes}`);
      if (r.text !== undefined) out(r.text);
    }
    return rows.length ? 0 : 1;
  }
  if (sub === "path") {
    const addr = positional(args)[0];
    if (!addr) { err("missing address"); return 2; }
    try {
      const resolved = resolveKbPath(root, addr, {
        repo: flag(args, "--repo") || process.env.DIA_REPO_ROOT,
        skillsDir: flag(args, "--skills-dir") || process.env.DIA_KB_SKILLS_DIR,
        runtime: flag(args, "--runtime") || process.env.DIA_KB_RUNTIME,
      });
      out(has(args, "--json") ? JSON.stringify(resolved, null, 1) : resolved.command);
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return e?.code === 4 ? 4 : 2;
    }
  }
  if (sub === "review") {
    const res = await lint(root, db, Number(flag(args, "--stale-days") || 180));
    const data = {
      missing: res.review_missing_paths,
      overdue: res.review_overdue,
      stale: res.stale,
    };
    if (has(args, "--json")) out(JSON.stringify(data, null, 1));
    else {
      out(`review missing: ${data.missing.length}`);
      for (const p of data.missing) out(`  missing  ${p}`);
      out(`review overdue: ${data.overdue.length}`);
      for (const r of data.overdue) out(`  overdue  ${r.path} (review_by ${r.review_by})`);
      out(`stale: ${data.stale.length}`);
      for (const r of data.stale) out(`  stale    ${r.path} (${r.age_days}d)`);
    }
    return data.missing.length || data.overdue.length ? 1 : 0;
  }
  if (sub === "lint") {
    const res = await lint(root, db, Number(flag(args, "--stale-days") || 180));
    if (has(args, "--json")) out(JSON.stringify(res, null, 1));
    else {
      out(`docs ${res.docs} | bytes ${res.bytes} | tokens≈${res.tokens_est}`);
      out(`index covered: ${res.index_covered} | missing: ${res.index_missing.length}`);
      out(`review missing: ${res.review_missing} | overdue: ${res.review_overdue.length} | stale: ${res.stale.length}`);
      out(`broken links: ${res.broken_links.length}`);
      for (const b of res.broken_links.slice(0, 10)) out(`  broken  ${b.path} -> ${b.link}`);
      for (const m of res.index_missing.slice(0, 10)) out(`  missing  ${m}`);
      for (const b of res.biggest) out(`  big      ${b.path} (~${b.tokens} tokens)`);
    }
    if (has(args, "--strict")) return res.index_missing.length || res.broken_links.length || res.review_overdue.length ? 1 : 0;
    return 0;
  }
  if (sub === "get") {
    const rel = positional(args)[0];
    if (!rel) { err("missing path"); return 2; }
    try { out(getDoc(root, rel, flag(args, "--section"))); return 0; }
    catch (e: any) { err(e?.message || String(e)); return 2; }
  }
  if (sub) {
    const rc = delegateKb(sub, args);
    if (rc !== null) return rc;
  }
  help();
  return 0;
}

async function ingestCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const domain = flag(args, "--domain") || "local";
  if (domain === "yan" && !has(args, "--i-own-this")) {
    err("refusing: --domain yan requires --i-own-this (work data stays in the work domain)");
    return 3;
  }
  if (sub === "sessions") {
    if (domain === "yan") err("warning: ingesting work-domain sessions; output stays on this machine");
    const sources = (flag(args, "--source") || "all");
    const res = await ingest({
      sources: sources === "all" ? undefined : [sources as "dsh" | "opencode"],
      domain,
      since: flag(args, "--since"),
      full: has(args, "--full"),
      limit: flag(args, "--limit") ? Number(flag(args, "--limit")) : undefined,
      dryRun: has(args, "--dry-run"),
      sessionsRoot: flag(args, "--sessions-root"),
      opencodeDb: flag(args, "--opencode-db"),
      outDir: flag(args, "--out"),
      cacheDir: flag(args, "--cache-dir"),
      project: flag(args, "--project"),
    });
    if (has(args, "--json")) {
      out(JSON.stringify({ scanned: res.scanned, skipped: res.skipped, written: res.written, candidates: res.candidates, redactions: res.redactions }));
    } else {
      out(`scanned ${res.scanned} | skipped ${res.skipped} | written ${res.written} | candidates ${res.candidates}`);
      out(`redactions: ${JSON.stringify(res.redactions)}`);
      for (const e of res.episodes.slice(0, 5)) out(`  ${e.ts_start}  ${e.source}  turns=${e.turns} tools=${e.tools.reduce((a, t) => a + t.count, 0)}  ${e.summary.slice(0, 60)}`);
    }
    return 0;
  }
  if (sub === "git") {
    const repo = flag(args, "--repo");
    if (!repo) { err("missing --repo"); return 2; }
    const since = flag(args, "--since") || "30 days ago";
    const rows = readGitUpdates(repo, since, flag(args, "--limit") ? Number(flag(args, "--limit")) : 200);
    if (has(args, "--json")) out(JSON.stringify(rows, null, 1));
    else for (const r of rows) out(`${r.time}  ${r.hash.slice(0, 8)}  ${r.subject}  (${r.files.length} files)`);
    return 0;
  }
  err("usage: dia ingest sessions|git ...");
  return 2;
}

async function auditCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  if (sub === "append") {
    const session = flag(args, "--session");
    const tool = flag(args, "--tool");
    if (!session || !tool) { err("missing --session/--tool"); return 2; }
    let params: unknown = null;
    if (flag(args, "--params")) {
      try { params = JSON.parse(flag(args, "--params")!); } catch { err("bad --params json"); return 2; }
    }
    const ev = audit.append({
      session, tool, params,
      agent: flag(args, "--agent") || null,
      decision: (flag(args, "--decision") || "allow") as any,
      waiver_id: flag(args, "--waiver"),
      risk: flag(args, "--risk") ? Number(flag(args, "--risk")) : undefined,
      exit: flag(args, "--exit-code") ? Number(flag(args, "--exit-code")) : undefined,
      redline: has(args, "--redline"),
      note: flag(args, "--note"),
    });
    out(asJson ? JSON.stringify(ev) : "audit appended: " + ev.tool + " " + ev.decision);
    return 0;
  }
  if (sub === "verify") {
    const session = flag(args, "--session");
    if (!session) { err("missing --session"); return 2; }
    const auto = !flag(args, "--calls");
    const calls = auto ? countCalls(session) : Number(flag(args, "--calls"));
    if (Number.isNaN(calls)) { err("bad --calls"); return 2; }
    const chained = has(args, "--chain");
    const r = audit.verify(session, calls, { chain: chained });
    const chain = r.chain;
    const p = chain?.protection;
    const protect = p
      ? ` protection=${p.state}${p.verdict ? ":" + p.verdict : ""}${p.fatal ? " (failing closed)" : ""}`
        + (p.path ? ` checkpoint=${p.path}` : "")
      : "";
    const extra = chained && chain
      ? ` chain=${chain.ok ? "ok" : "broken" + (chain.broken_at !== null ? "@" + chain.broken_at : "") + " " + chain.reason}`
        + ` checked=${chain.checked} legacy=${chain.legacy} head=${chain.head_seq ?? "-"}`
        + (chain.tail_truncated ? " tail_truncated=true" : "")
        + protect
      : "";
    out(asJson ? JSON.stringify({ ...r, expected_source: auto ? "runtime" : "manual" })
      : `audit_rows=${r.audit_rows} expected=${r.expected_calls} (${auto ? "runtime" : "manual"}) ok=${r.ok} gap=${r.gap}${extra}`);
    return r.ok ? 0 : 1;
  }
  if (sub === "score") {
    const session = flag(args, "--session");
    if (!session) { err("missing --session"); return 2; }
    const r = audit.score(session);
    out(asJson ? JSON.stringify(r) : `score=${r.score} level=${r.level} (${r.reasons.join(", ")})`);
    return 0;
  }
  if (sub === "tail") {
    const n = Number(flag(args, "--n") || 20);
    const rows = audit.tail(n);
    if (asJson) out(JSON.stringify(rows, null, 1));
    else for (const r of rows) out(`${r.ts} ${r.session} ${r.tool} ${r.decision}${r.redline ? " REDLINE" : ""}`);
    return 0;
  }
  err("usage: dia audit append|verify|score|tail");
  return 2;
}

async function freezeCli(argv: string[]): Promise<number> {
  const [first, ...rest] = argv;
  const bare = !first || first.startsWith("-");
  const sub = bare ? "freeze" : first;
  const args = bare ? argv : rest;
  const asJson = has(args, "--json");
  if (sub === "status") {
    const st = freeze.status();
    if (asJson) out(JSON.stringify(st, null, 1));
    else out(st.frozen ? `FROZEN since ${st.since} by ${st.by}: ${st.reason}` : "normal");
    return st.frozen ? 1 : 0;
  }
  if (sub === "thaw") {
    try {
      const r = freeze.thaw({ reason: flag(args, "--reason") || "", human: has(args, "--i-am-human") });
      out(asJson ? JSON.stringify(r) : (r.thawed ? "thawed" : "not frozen"));
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return 3;
    }
  }
  // `dia freeze --help` 由 main 的 helpGate 统一拦截（此处原分支因 bare 判定恒不可达，已删）
  const reason = flag(args, "--reason");
  if (!reason) { err("missing --reason"); return 2; }
  const st = freeze.freeze({ reason, by: has(args, "--auto") ? "auto" : "human", lastEpisode: flag(args, "--last-episode"), session: flag(args, "--session") });
  out(asJson ? JSON.stringify(st) : `frozen: ${st.reason}`);
  return 0;
}

async function guardCli(argv: string[]): Promise<number> {
  const st = freeze.status();
  const asJson = has(argv, "--json");
  if (asJson) out(JSON.stringify({ ...st, action: st.frozen ? "block" : "allow" }));
  else out(st.frozen ? `blocked: ${st.reason}` : "allow");
  return st.frozen ? 42 : 0;
}

async function taskCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  const csv = (name: string) => (flag(args, name) || "").split(",").map((x) => x.trim()).filter(Boolean);
  try {
    if (sub === "add") {
      const title = positional(args).join(" ") || flag(args, "--title");
      if (!title) { err("missing title"); return 2; }
      const prog = flag(args, "--progress");
      const t = task.add(title, {
        role: flag(args, "--role"), judge: flag(args, "--judge"), owner: flag(args, "--owner"),
        deps: csv("--depends"), touches: csv("--touches"),
        prio: flag(args, "--prio"), start: flag(args, "--start"), due: flag(args, "--due"),
        progress: prog === undefined ? undefined : task.normProgress(prog),
      });
      out(asJson ? JSON.stringify(t) : `${t.id} ${t.title}`);
      return 0;
    }
    if (sub === "list") {
      const rows = task.list();
      out(asJson ? JSON.stringify(rows, null, 1) : rows.map((t) => `${t.id}\t${t.status}\t${t.title}${t.owner ? `\towner=${t.owner}` : ""}${t.deps.length ? `\tdeps=${t.deps.length}` : ""}`).join("\n") || "(none)");
      return 0;
    }
    if (sub === "link") {
      const id = positional(args)[0];
      if (!id) { err("usage: dia task link <id> [--depends a,b] [--remove-depends c] [--touches p1,p2] [--remove-touches p3]"); return 2; }
      const t = task.link(id, { addDeps: csv("--depends"), removeDeps: csv("--remove-depends"), addTouches: csv("--touches"), removeTouches: csv("--remove-touches") });
      out(asJson ? JSON.stringify(t) : `${t.id}\tdeps=${t.deps.join(",") || "-"}\ttouches=${t.touches.join(",") || "-"}`);
      return 0;
    }
    if (sub === "plan") {
      const id = positional(args)[0];
      if (!id) { err("usage: dia task plan <id> [--prio P1] [--start YYYY-MM-DD] [--due YYYY-MM-DD] [--progress 0-100]"); return 2; }
      const prog = flag(args, "--progress");
      const t = task.plan(id, {
        prio: flag(args, "--prio"), start: flag(args, "--start"), due: flag(args, "--due"),
        progress: prog === undefined ? undefined : task.normProgress(prog),
      });
      out(asJson ? JSON.stringify(t) : `${t.id}\tprio=${t.prio || "-"}\tstart=${t.start || "-"}\tdue=${t.due || "-"}\tprogress=${t.progress ?? "-"}`);
      return 0;
    }
    if (sub === "split") {
      const id = positional(args)[0];
      const into = flag(args, "--into");
      if (!id || !into) { err("usage: dia task split <id> --into \"切片A,切片B\" [--slice 切片A] [--force]"); return 2; }
      const parent = task.split(id, into.split(","), {
        slice: flag(args, "--slice"), role: flag(args, "--role"), judge: flag(args, "--judge"),
        touches: csv("--touches"), force: has(args, "--force"),
      });
      const kids = (parent.split_children || []).map((cid) => { const c = task.get(cid); return `${c.id}\t${c.title}${c.slice ? "\t[slice]" : ""}`; });
      out(asJson ? JSON.stringify(parent) : `${parent.id}\tchildren=${(parent.split_children || []).length}\n${kids.join("\n")}`);
      return 0;
    }
    if (sub === "status") {
      const id = positional(args)[0];
      const st = positional(args)[1] as task.Status;
      if (!id || !st) { err("usage: dia task status <id> <status> [--evidence ...] [--reason R] [--blocked-reason R]"); return 2; }
      const t = task.status(id, st, flag(args, "--evidence"), { closureReason: flag(args, "--reason"), blockedReason: flag(args, "--blocked-reason") });
      out(asJson ? JSON.stringify(t) : `${t.id} -> ${t.status}${t.closure_reason ? ` (${t.closure_reason})` : ""}`);
      return 0;
    }
    if (sub === "done") {
      const id = positional(args)[0];
      if (!id) { err("missing id"); return 2; }
      const t = task.status(id, "done", flag(args, "--evidence"), { closureReason: flag(args, "--reason") });
      out(asJson ? JSON.stringify(t) : `${t.id} -> done${t.closure_reason ? ` (${t.closure_reason})` : ""}`);
      return 0;
    }
  } catch (e: any) { err(e?.message || String(e)); return 30; }
  err("usage: dia task add|list|link|plan|split|status|done");
  return 2;
}

async function graphCli(argv: string[]): Promise<number> {
  const asJson = has(argv, "--json");
  if (has(argv, "--serve")) {
    const cands = [
      process.env.DIA_GRAPH_WEB_BIN,
      join(paths.installDir(), "packages", "graph-web", "dist", "main.js"),
      join(process.cwd(), "packages", "graph-web", "dist", "main.js"),
    ].filter(Boolean) as string[];
    const bin = cands.find((p) => { try { return existsSync(p); } catch { return false; } });
    if (!bin) { err("E_WEB: 未找到 graph-web 可选包（重装 @minonl/dia 或设 DIA_GRAPH_WEB_BIN）"); return 2; }
    const args: string[] = [];
    for (const k of ["--port", "--now"]) if (flag(argv, k) !== undefined) args.push(k, flag(argv, k)!);
    if (has(argv, "--no-open")) args.push("--no-open");
    return await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, [bin, ...args], { stdio: "inherit" });
      child.on("exit", (code) => resolve(code ?? 0));
      child.on("error", (e) => { err(`E_RUNTIME: ${e.message}（graph-web 需要 node 或 bun）`); resolve(2); });
    });
  }
  if (has(argv, "--next") || has(argv, "--explain") || has(argv, "--lint")) {
    const tasks = task.list();
    const dr = plan.derive(tasks);
    if (has(argv, "--explain")) {
      const id = flag(argv, "--explain");
      if (!id || id.startsWith("--")) { err("usage: dia graph --explain <id>"); return 2; }
      const t = tasks.find((x) => x.id === id);
      const d = dr.byId.get(id);
      if (!t || !d) { err(`E_GRAPH: 任务不存在 ${id}`); return 2; }
      const info = {
        id, title: t.title, status: t.status, declared: t.prio ?? null, eff: d.eff_prio,
        inherited: d.prio_inherited, source: d.prio_source ?? null,
        ready: d.ready, startable: d.startable, rank: d.rank,
        blocked_by: d.blocked_by, released_by: d.released_by, dangling: d.dangling_deps,
        unblocks: d.unblocks, critical: d.critical, slice: !!t.slice,
      };
      out(asJson ? JSON.stringify(info) : [
        `${id}  ${t.title}`,
        `status=${t.status}  declared=${info.declared ?? "-"}  eff=${info.eff}${d.prio_inherited ? ` (继承自 ${d.prio_source?.id} ${d.prio_source?.declared}, ${d.prio_source?.distance} 跳)` : ""}`,
        `ready=${d.ready}  startable=${d.startable}  rank=${d.rank ?? "-"}  unblocks=${d.unblocks}  critical=${d.critical}`,
        `blocked_by=${d.blocked_by.join(",") || "-"}  released_by=${d.released_by.join(",") || "-"}  dangling=${d.dangling_deps.join(",") || "-"}`,
      ].join("\n"));
      return 0;
    }
    if (has(argv, "--lint")) {
      const findings = dr.lint;
      out(asJson ? JSON.stringify({ findings, cycles: dr.cycles }) : (findings.length ? findings.map((f) => `${f.kind}\t${f.id}\t${f.detail}`).join("\n") : "(clean)"));
      return dr.cycles.length ? 3 : 0;
    }
    if (has(argv, "--seats")) {
      const nRaw = flag(argv, "--seats");
      const n = Number(nRaw);
      if (!Number.isInteger(n) || n < 0) { err("E_USAGE: --seats 必须是 >=0 的整数"); return 2; }
      const ttlRaw = flag(argv, "--presence-ttl");
      let ttlMs: number | undefined;
      if (ttlRaw) {
        const m = /^(\d+)([mhd])$/.exec(ttlRaw.trim());
        if (!m) { err("E_USAGE: --presence-ttl 形如 30m / 4h"); return 2; }
        ttlMs = Number(m[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"]);
      }
      const nowRaw = flag(argv, "--now");
      const now = nowRaw ? new Date(nowRaw) : undefined;
      if (now && Number.isNaN(now.getTime())) { err("E_USAGE: 非法 --now"); return 2; }
      // 任一 dia 命令都刷新 presence：先把发起会话登记为在线（无会话标识时跳过）
      try { collab.whoami({ session }); } catch { /* no session */ }
      const res = seats.assignSeats(tasks, { seats: n, now, presenceTtlMs: ttlMs });
      if (asJson) out(JSON.stringify(res, null, 1));
      else {
        if (!res.seats.length) out("(没有在线席位；先跑 dia whoami 注册会话)");
        else for (const s of res.seats) out(`seat ${s.seat}\t${s.state}\t${s.focus || "-"}\tpresence=${s.presence_at}`);
        for (const a of res.assignments) out(`  → ${a.seat}\t${a.task}\trank=${a.rank}\t${a.eff}\tcost=${a.cost}\t${a.why}`);
        for (const u of res.unassigned) out(`  · 未分配 ${u.task}\trank=${u.rank}\t${u.reason}`);
        for (const c of res.conflicts) out(`  ⚠ ${c.kind}\t${c.task}\t${c.detail}`);
        out(`metrics: assignments=${res.metrics.assignments} idle=${res.metrics.idle_slots} online=${res.metrics.online}`);
      }
      return dr.cycles.length ? 3 : 0;
    }
    // --next [n]
    const raw = flag(argv, "--next");
    const n = raw && /^\d+$/.test(raw) ? Math.max(1, Number(raw)) : 5;
    const next = buildNext(tasks.map((t) => {
      const d = dr.byId.get(t.id)!;
      return {
        id: t.id, title: t.title, status: t.status, rank: d.rank,
        declared: t.prio ?? null, eff: d.eff_prio, inherited: d.prio_inherited,
        critical: d.critical, unblocks: d.unblocks, blocked_by: d.blocked_by,
        ready: d.ready, startable: d.startable, rank_reason: d.rank_reason,
      };
    }), n);
    out(asJson ? JSON.stringify(next)
      : (next.items.length ? next.items.map((x, i) => `#${i + 1}\t${x.id}\t${x.eff}${x.inherited ? "(继承)" : ""}\t${x.title}\t${x.why}`).join("\n") : "(没有可开工任务)"));
    return dr.cycles.length ? 3 : 0;
  }
  if (has(argv, "--export-html") || has(argv, "--out")) {
    const nowRaw = flag(argv, "--now");
    const now = nowRaw ? new Date(nowRaw) : new Date();
    if (Number.isNaN(now.getTime())) { err(`E_GRAPH: --now 不是合法时间（收到 ${nowRaw}）`); return 2; }
    const limitRaw = flag(argv, "--limit");
    const limit = has(argv, "--all") ? 0 : (limitRaw === undefined ? 500 : Number(limitRaw));
    if (!Number.isInteger(limit) || limit < 0) { err("E_GRAPH: --limit 必须是 >=0 的整数"); return 2; }
    const stamp = `${graphHtml.localDay(now).replace(/-/g, "")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
    const argPath = flag(argv, "--export-html");
    const positionalOut = argPath && !argPath.startsWith("-") ? argPath : "";
    const outPath = flag(argv, "--out") || positionalOut || join(paths.diaHome(), "export", `graph-${stamp}.html`);
    if (existsSync(outPath) && !has(argv, "--force")) { err(`E_GRAPH: 已存在 ${outPath}（用 --force 覆盖）`); return 2; }
    try {
      const g = graph.build({ task: flag(argv, "--task") });
      const html = graphHtml.renderHtml(g, { now, redact: has(argv, "--redact"), limit, claims: claims.list().length });
      mkdirSync(join(outPath, ".."), { recursive: true });
      writeFileSync(outPath, html, { mode: 0o600 });
      out(outPath);
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return String(e?.message || e).startsWith("E_GRAPH") ? 2 : 31;
    }
  }
  if (has(argv, "--tui") || has(argv, "--watch")) {
    const width = Number(flag(argv, "--width") || 0);
    const tuiOpts = {
      color: !!process.stdout.isTTY && !has(argv, "--no-color"),
      status: flag(argv, "--status"),
      owner: flag(argv, "--owner"),
      width: width > 0 ? width : undefined,
    };
    const paint = (g: any) => out(graphTui.render(g, tuiOpts));
    try {
      if (has(argv, "--watch")) return await graphTui.watch(() => graph.build({ task: flag(argv, "--task") }), tuiOpts);
      const g = graph.build({ task: flag(argv, "--task") });
      paint(g);
      return g.cycles.length ? 3 : 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return String(e?.message || e).startsWith("E_GRAPH") ? 2 : 31;
    }
  }
  try {
    const g = graph.build({ task: flag(argv, "--task") });
    if (asJson) out(JSON.stringify(g, null, 1));
    else {
      for (const n of g.nodes.filter((x) => x.kind === "task")) {
        out(`${n.label}\t[${n.status || "?"}]${n.owner ? `\towner=${n.owner}` : ""}`);
        for (const e of g.edges.filter((x) => x.from === n.id && x.kind === "depends_on")) out(`  -> ${e.to.replace(/^task:/, "")}`);
      }
      const claimEdges = g.edges.filter((e) => e.kind === "claims");
      if (claimEdges.length) {
        out("claims:");
        for (const e of claimEdges) out(`  ${e.from.replace(/^session:/, "")} -> ${e.to.replace(/^path:/, "")}`);
      }
      for (const c of g.cycles) out(`⚠ cycle: ${c.join(" -> ")}`);
    }
    return g.cycles.length ? 3 : 0;
  } catch (e: any) {
    err(e?.message || String(e));
    return String(e?.message || e).startsWith("E_GRAPH") ? 2 : 31;
  }
}




async function agentsCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  try {
    if (!sub || sub === "list") {
      const rows = agents.list({ live: has(args, "--live") });
      out(asJson ? JSON.stringify(rows, null, 1)
        : rows.map((r) => `${r.agent}\t${r.live ? "live" : "offline"}${r.mismatch ? "(!mismatch)" : ""}\t${r.host}\t${r.pane ?? "-"}\t${r.cwd ?? "-"}`).join("\n") || "(none)");
      return 0;
    }
    if (sub === "register") {
      const agent = flag(args, "--agent") || positional(args)[0];
      if (!agent) { err("usage: dia agents register --agent X --host codex [--pane %3] [--cwd DIR]"); return 2; }
      const r = agents.register({ agent, host: flag(args, "--host") || "codex", pane: flag(args, "--pane"), cwd: flag(args, "--cwd"), session: flag(args, "--session"), acp_cmd: flag(args, "--acp-cmd"), pid: flag(args, "--pid") ? Number(flag(args, "--pid")) : undefined });
      out(asJson ? JSON.stringify(r) : `registered ${r.agent} (${r.host}) pane=${r.pane ?? "-"}`);
      return 0;
    }
    if (sub === "unregister") {
      const agent = positional(args)[0];
      if (!agent) { err("usage: dia agents unregister <agent>"); return 2; }
      out(agents.unregister(agent) ? `unregistered ${agent}` : `(not found) ${agent}`);
      return 0;
    }
    if (sub === "discover") {
      const rows = agents.discoverTmux();
      out(asJson ? JSON.stringify(rows, null, 1) : rows.map((r) => `${r.agent}\t${r.session}\t${r.pane}\t${r.cwd}`).join("\n") || "(none)");
      return 0;
    }
  } catch (e: any) { err(e?.message || String(e)); return 31; }
  err("usage: dia agents list|register|unregister|discover");
  return 2;
}

/** 会话 id 形状：v2 只认 `ses_*`（`session:ses_*` 前缀也接受，去掉前缀）；其它一律报错，**不猜**。 */
function normalizeTo(raw?: string): string | null {
  const s = String(raw ?? "").trim().replace(/^session:/, "");
  return /^ses_[A-Za-z0-9_.-]+$/.test(s) ? s : null;
}

/** 给「to 不是会话 id」的调用方一句能照做的提示（不静默落到任何其它存储）。 */
function toFormatError(raw: string | undefined, cmd: string): number {
  err(`E_USAGE: ${cmd} 的收件人必须是会话 id（形如 ses_xxx / session:ses_xxx），收到 ${JSON.stringify(raw ?? "")}`);
  err(`  提示：先 \`dia whoami\` 查自己的会话 id；对方会话 id 用 \`dia msg inbox --json\` 里的 from.session_id 或 \`dia collab board\` 确认`);
  err(`  （v1 的「按 agent 名投递」已下线，所有消息只落在 ~/.dia/collab/inbox/<session_id>/）`);
  return 2;
}

/** 等一条消息进入终态（v2）。返回最终 state；超时返回 "timeout"。 */
async function waitTerminal(id: string, timeoutMs: number): Promise<string> {
  const started = Date.now();
  const terminal = new Set(["replied", "closed", "escalated"]);
  while (Date.now() - started < timeoutMs) {
    try {
      const m = collab.show(id);
      if (terminal.has(m.state)) return m.state;
    } catch { /* 尚未落盘/刚被移动：继续等 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return "timeout";
}

/** 异步投递日志落在 v2 目录（`~/.dia/collab/deliver/`），不再污染 v1 的 `~/.dia/msg/<agent>/`。 */
function deliverLogDir(): string { return join(paths.diaHome(), "collab", "deliver"); }

function spawnDetachedDelivery(rest: string[]): { pid?: number; log: string } {
  const id = rest[0] || `unknown-${Date.now()}`;
  const dir = deliverLogDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = join(dir, `deliver-${id}.log`);
  const fd = openSync(log, "a");
  const bin = process.argv[1];
  const child = spawn(process.execPath, [bin, "msg", "deliver", ...rest, "--wait"], {
    detached: true, stdio: ["ignore", fd, fd], env: process.env,
  });
  child.unref();
  return { pid: child.pid, log };
}

/** 已下线的 v1 子命令：不再维护，给出替代命令并退出 2（不留半吊子行为）。 */
const RETIRED: Record<string, string> = {
  "needs-info": "用 `dia close <id> --reason no-follow-on` 说明不需要跟进，或 `dia reply <id> --body \"缺什么\"` 说明缺什么",
  stuck: "用 `dia collab board --refresh`（按优先级/积压看板）或 `dia msg stats`（积压与最老消息年龄）",
  thread: "用 `dia msg trace <id> --json` 看全链路，或 `dia show <id>` 看单条",
  agents: "用 `dia collab board` / `dia agents list`（后者查的是注册表，不是消息目录）",
  delivered: "传输层回写由 `dia msg deliver --transport acp|tmux` 自动完成，不需要手动 `delivered`",
};
/** thread 满 3 次往返时的统一指引（stdout，exit 2；#290 之前这里是「静默拒绝」）。 */
const THREAD_FULL_HINT = "该 thread 已满 3 次往返，请新开线程或转人工（可加 --new-thread 自动续）";

/** 只改名不改语义的别名：直接转给新名字。 */
function msgOutcome(m: collab.MessageV2, asJson: boolean, extra?: Record<string, unknown>): number {
  const nt = m.notify ? `\tnotified=${m.notify.channel}${m.notify.reason ? `(${m.notify.reason})` : ""}` : "";
  // queued 的语义提示单独一段，避免破坏既有 `(queued)` 断言
  const ntHint = m.notify?.reason === "queued" ? `\t未唤醒/未消费` : "";
  out(asJson
    ? JSON.stringify(extra ? { ...m, ...extra } : m, null, 1)
    : `${m.id}\t${m.thread_id}#${m.seq}\t${m.from.session_id} → ${m.to.session_id}\t${m.kind}\t${m.subject}${nt}${ntHint}`);
  return 0;
}

async function msgCli(argv: string[]): Promise<number> {
  const [rawSub, ...args] = argv;
  const sub = rawSub;
  const asJson = has(args, "--json");
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    // 与 `dia msg --help` 同源：文案在 msg-help.ts（help.ts 的 HELP_TEXTS["msg"] 引用同一常量）
    out(MSG_HELP);
    return 0;
  }
  if (sub in RETIRED) {
    err(`E_RETIRED: dia msg ${sub} 已下线（v1 存储不再维护）。替代：${RETIRED[sub]}`);
    return 2;
  }

  // ── 系统维护类（与「收发某条消息」无关）────────────────────────────
  if (sub === "upkeep") {
    const r = collab.upkeep({ scan: () => exposeScan.scanExposed() });
    if (asJson) { out(JSON.stringify(r, null, 1)); return 0; }
    out(`retried=${r.retried.length}  escalated=${r.escalated.length}  swept=${r.swept.burned}/${r.swept.scanned}`);
    for (const x of r.retried) out(`  retry ${x.id} notified=${x.channel}${x.reason ? `(${x.reason})` : ""}`);
    for (const x of r.escalated) out(`  escalate ${x.id} age=${Math.round(x.age_ms / 60000)}min`);
    return 0;
  }
  if (sub === "retry") {
    // `--queue`：workbench 未解析消息出队（track:/group: 地址在 handoff/bind 后重投）
    if (has(args, "--queue")) {
      const rc = routeMsgRetry(args);
      if (rc !== null) return rc;
    }
    const r = collab.retryDue();
    if (asJson) { out(JSON.stringify({ retried: r }, null, 1)); return 0; }
    if (!r.length) out("(nothing to retry)");
    for (const x of r) out(`${x.id}\t${x.session}\tnotified=${x.channel}${x.reason ? `(${x.reason})` : ""}`);
    return 0;
  }
  if (sub === "escalate") {
    if (!has(args, "--due")) { err("usage: dia msg escalate --due（按 TTL 升级到期消息；日常由 dia collab enable 注册的定时任务跑）"); return 2; }
    const due = collab.escalateDue();
    if (asJson) { out(JSON.stringify({ escalated: due }, null, 1)); return 0; }
    if (!due.length) out("(nothing due)");
    for (const d of due) out(`${d.id}\t${d.session}\tage=${Math.round(d.age_ms / 60000)}min`);
    return 0;
  }
  if (sub === collab.ACP_NOTIFY_ENTRY) {
    // 内部子命令：由 `notify()` spawn，后台跑一轮 ACP（init → session/load → prompt）。
    const [sid, id] = positional(args);
    if (!sid || !id) { err(`usage: dia msg ${collab.ACP_NOTIFY_ENTRY} <session> <id>`); return 2; }
    const r = await collab.acpNotify(sid, id);
    if (!r.ok) err(`E_ACP_NOTIFY: ${r.reason}`);
    return r.ok ? 0 : 1;
  }
  if (sub === collab.RETRY_SOON_ENTRY) {
    // 内部子命令（也允许手动跑一次）：`E_API_BUSY` 后的短重试，15s→30s→60s，成功即写 inject.verified/injected_at。
    const id = positional(args)[0];
    if (!id) { err(`usage: dia msg ${collab.RETRY_SOON_ENTRY} <id>`); return 2; }
    const r = await collab.retrySoon(id);
    if (asJson) { out(JSON.stringify(r, null, 1)); return r.ok ? 0 : 1; }
    out(`${id}\tretry-soon ok=${r.ok} attempts=${r.attempts}${r.reason ? ` reason=${r.reason}` : ""}`);
    return r.ok ? 0 : 1;
  }
  if (sub === collab.PROMOTE_SOON_ENTRY) {
    // 内部子命令：notify 入队后由 spawnPromoteSoon 拉起，睡到 promote 窗口到期就把这条消息唤醒一次。
    const id = positional(args)[0];
    if (!id) { err(`usage: dia msg ${collab.PROMOTE_SOON_ENTRY} <id>`); return 2; }
    const r = await collab.promoteSoon(id);
    if (asJson) { out(JSON.stringify(r, null, 1)); return r.ok ? 0 : 1; }
    out(`${id}\tpromote-soon ok=${r.ok}${r.reason ? ` reason=${r.reason}` : ""}`);
    return r.ok ? 0 : 1;
  }
  if (sub === "dsh") {
    const act = positional(args)[0] || "check";
    const profile = flag(args, "--profile");
    const r = msgDsh.install({ profile, dryRun: act !== "install" || has(args, "--dry-run") });
    if (asJson) out(JSON.stringify(r, null, 1));
    else {
      out(`profile=${r.profile || "-"}  plugin=${r.pluginDir}`);
      out(`  源：${msgDsh.pluginSource()}`);
      if (r.error) out(`  ! ${r.error}`);
      else if (!r.applied) { out("  计划："); for (const s of r.steps) out(`   - ${s}`); out(`  patch 片段：\n${r.snippet}`); }
      else out(`  完成：${r.steps.join(" → ")}`);
    }
    return r.error ? 1 : 0;
  }
  if (sub === "status") {
    // 只读：状态 + 时间线（数据来自消息快照与既有事件流，不写任何东西）
    const id = positional(args)[0];
    if (!id) { err("usage: dia msg status <id> [--json]"); return 2; }
    try {
      const st = collab.status(id);
      const probe = msgProbe.probeMessage({ id, to: { session_id: st.to }, exposed_at: st.exposed_at, state: st.state });
      if (asJson) { out(JSON.stringify({ ...st, probe }, null, 1)); return 0; }
      out(`${st.id}\tstate=${st.state}\tchannel=${st.channel}\tattempts=${st.attempts}${st.exhausted ? `\texhausted=1(${st.exhausted_reason}${st.last_error ? `, ${st.last_error}` : ""})` : ""}`);
      if (st.exhausted) out(`  ⚠ 投递已放弃（${st.exhausted_reason === "ttl" ? "超过 TTL" : "重试次数用尽"}）：正文保留，可人工抢救 dia msg deliver ${st.to} ${st.id} --transport opencode-api --wake`);
      out(`  thread=${st.thread_id}#${st.seq}${st.continued_from ? `\t续接自=${st.continued_from}` : ""}`);
      if (st.refs && Object.keys(st.refs).length) out(`  refs=${Object.entries(st.refs).map(([k, v]) => `${k}=${v}`).join(" ")}`);
      const resumeDisp = st.resume === null ? "-" : `${st.resume}(${st.wake_by})`;
      out(`  kind=${st.kind}\tresume=${resumeDisp}\t${st.from} → ${st.to}`);
      out(`  投递实况：${probe.state}${probe.skipped ? `（探测降级：${probe.skipped}）` : ""}${probe.next ? `\n    下一步：${probe.next}` : ""}`);
      if (st.next_retry_at) out(`  next_retry_at=${st.next_retry_at}`);
      out(`  subject=${st.subject}`);
      out(`  timeline：`);
      for (const r of st.timeline) out(`    ${r.ts}  ${r.step}${r.detail ? `  ${r.detail}` : ""}`);
      out(`  完整快照：dia msg show ${st.id}`);
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return String(e?.message || e).startsWith("E_NOT_FOUND") ? 21 : 31;
    }
  }
  if (sub === "trace") {
    const id = positional(args)[0];
    if (!id) { err("usage: dia msg trace <id> [--json]"); return 2; }
    const rows = msgEvents.timeline(id);
    if (asJson) { out(JSON.stringify({ id, events: msgEvents.forMessage(id), timeline: rows }, null, 1)); return 0; }
    if (!rows.length) { out(`(no events for ${id})`); return 1; }
    for (const r of rows) out(`${r.ts}  +${r.delta_ms}ms  ${r.event}${r.detail ? `  ${r.detail}` : ""}`);
    return 0;
  }
  if (sub === "stats") {
    const since = flag(args, "--since");
    const st = collab.messageStats({ since });
    const sinceMs = (() => {
      if (!since) return 7 * 86400000;
      const m = /^(\d+)([dhm])$/.exec(since.trim());
      return m ? Number(m[1]) * ({ d: 86400000, h: 3600000, m: 60000 }[m[2] as "d" | "h" | "m"]) : undefined;
    })();
    const inj = msgEvents.injectStats(sinceMs);
    if (asJson) { out(JSON.stringify({ ...st, inject: inj }, null, 1)); return 0; }
    const f = (v: number | null | undefined) => v === null || v === undefined ? "-" : String(v);
    out(`cohort total=${st.cohort.total}  delivered=${f(st.cohort.delivered_rate)}  exposed=${f(st.cohort.exposed_rate)}  ack=${f(st.cohort.ack_rate)}  reply=${f(st.cohort.reply_rate)}`);
    out(`  inject=${f(inj.rate)}（attempted=${inj.attempted} verified=${inj.verified}）`);
    out(`  deliver_lag median=${f(st.cohort.deliver_lag_ms.median)}ms  reply_latency median=${f(st.cohort.reply_latency_ms.median)}ms（censored=${st.cohort.reply_latency_ms.censored}）`);
    out(`backlog=${st.backlog.count}  oldest=${st.backlog.oldest_age_ms}ms  orphan=${st.backlog.orphan}`);
    return 0;
  }
  if (sub === "stale") {
    const mins = Number(flag(args, "--older-than-min") || 30);
    const r = collab.stalePending({ olderThanMs: Math.max(1, mins) * 60_000 });
    const claimed = collab.claimedNotClosed({});
    if (asJson) { out(JSON.stringify({ ...r, claimed }, null, 1)); return has(args, "--check") && (r.count > 0 || claimed.count > 0) ? 2 : 0; }
    out(`stale=${r.count}  oldest=${Math.round(r.oldest_age_ms / 60_000)}min  limit=${mins}min`);
    out(`claimed=${claimed.count}  oldest=${Math.round(claimed.oldest_age_ms / 60_000)}min（认领后未 close/reply）`);
    if (r.ids.length) out(`ids: ${r.ids.join(", ")}`);
    if (!r.count && !claimed.count) out("（没有卡住的待办）");
    return has(args, "--check") && (r.count > 0 || claimed.count > 0) ? 2 : 0;
  }
  if (sub === "probe") {
    const oneId = positional(args)[0];
    if (oneId) {
      const m = collab.show(oneId);
      const r = msgProbe.probeMessage(m);
      if (asJson) { out(JSON.stringify(r, null, 1)); return 0; }
      out(`${r.id}\t${r.state}${r.skipped ? `\t(降级:${r.skipped})` : ""}`);
      if (r.inbox) out(`  inbox: delivery=${r.inbox.delivery} age=${Math.round(r.inbox.age_ms / 60000)}min`);
      if (r.history) out(`  history: seq=${r.history.seq}`);
      if (r.next) out(`  ${r.next}`);
      return 0;
    }
    const sid = flag(args, "--session");
    const agg = msgProbe.countInboxResident();
    if (asJson) { out(JSON.stringify(agg, null, 1)); return 0; }
    out(`inbox_resident=${agg.count}${agg.skipped ? `（探测降级：${agg.skipped}）` : ""}`);
    if (agg.ids.length) out(`ids: ${agg.ids.join(", ")}`);
    return 0;
  }
  if (sub === "digest") {
    const d = collab.writeEscalationDigest();
    if (asJson) { out(JSON.stringify(d, null, 1)); return 0; }
    out(`escalated=${d.count}  oldest=${Math.round(d.oldest_age_ms / 3600000)}h  按 kind=${JSON.stringify(d.by_kind)}`);
    out("（内部记录，不外发；targets 见 --json）");
    return 0;
  }
  if (sub === "seen") {
    const ids = positional(args);
    if (!ids.length) { err("usage: dia msg seen <id…>"); return 2; }
    const sid = collab.resolveSessionId(flag(args, "--session"));
    const n = collab.markExposed(sid, ids);
    out(asJson ? JSON.stringify({ session: sid, exposed: n }, null, 1) : `exposed ${n}/${ids.length}（${sid}）`);
    return 0;
  }
  // ── 旧数据导入 / 存储体检（只读优先）──────────────────────────────
  // `dia msg migrate`：v1 (~/.dia/msg) → v2 inbox，一次性导入，导入后可 show/ack/reply。
  // 取代旧的 `collab.migrateLegacy`（→ collab/legacy/ 只读），不再保留只读兼容路径。
  if (sub === "migrate") {
    const dry = !has(args, "--apply");
    const r = msgImport.importLegacyV1({ dryRun: dry, from: flag(args, "--from") });
    if (asJson) { out(JSON.stringify(r, null, 1)); return 0; }
    out(`${dry ? "dry-run（未写盘；加 --apply 执行）" : "已导入"}：扫描 ${r.total} 条，导入 ${r.imported}，已存在跳过 ${r.skipped}，不合格 ${r.invalid}`);
    for (const u of r.unresolved) out(`  ⚠ 提取不到会话 id：${u.agent_dir}（${u.files} 条，${u.reason}）—— 未导入，需人工判断归属`);
    if (has(args, "--verbose")) for (const row of r.rows) out(`  ${row.action}\t${row.agent_dir}/${row.file}\t${row.id}\t→ ${row.to}\t${row.state}`);
    out(`旧目录保留未删除：${join(paths.diaHome(), "msg")}（确认无误后手动清理）`);
    return 0;
  }
  if (sub === "analyze-storage") {
    const a = msgImport.analyzeStorage({ from: flag(args, "--from") });
    if (asJson) { out(JSON.stringify(a, null, 1)); return 0; }
    out(`v2 ${a.v2.root}`);
    out(`  sessions=${a.v2.sessions}  messages=${a.v2.messages}  states=${Object.entries(a.v2.by_state).map(([k, v]) => `${k}:${v}`).join(" ") || "-"}`);
    out(`  legacy（只读）=${a.v2.legacy_ids.length}`);
    out(`v1 ${a.v1.root}  ${a.v1.present ? "" : "(不存在)"}`);
    for (const g of a.v1.agents) {
      out(`  ${g.agent_dir}\tfiles=${g.files}\tsession=${g.session_id ?? "(提取不到)"}\t可导入=${g.importable}\t已导入=${g.already_imported}`);
    }
    out(`events ${a.events.dir}  files=${a.events.files}  lines=${a.events.lines}  坏行=${a.events.bad_lines}  月份=${a.events.first_month ?? "-"}..${a.events.last_month ?? "-"}`);
    for (const v of a.verdict) out(`  · ${v}`);
    return 0;
  }
  if (sub === "burn") {
    // 兜底：把已终态且还没焚的消息正文批量焚掉（默认 dry-run；--apply 才写盘；不会自动跑）
    if (has(args, "--apply") && has(args, "--dry-run")) { err("E_USAGE: --dry-run 与 --apply 只能给一个"); return 2; }
    // v2：单条止血——`dia msg burn <id> --reason acked|closed|...`（敏感正文手动下架）
    const oneId = positional(args, new Set(["--reason"]))[0];
    if (oneId) {
      const reason = String(flag(args, "--reason") || "acked");
      if (!has(args, "--apply")) { out(`dry-run：将焚 ${oneId}（reason=${reason}）；加 --apply 执行`); return 0; }
      const found = collab.show(oneId); // 不分收件箱：按 id 全局定位，再按真实收件人焚
      const burned = collab.burn(found.to.session_id, oneId, reason as any);
      out(asJson ? JSON.stringify({ id: oneId, burned_at: burned.burned_at, reason }, null, 1) : `已焚 ${oneId}（reason=${reason}）`);
      return 0;
    }
    const r = collab.burnTerminal({ closedOnly: has(args, "--closed"), apply: has(args, "--apply") });
    if (asJson) { out(JSON.stringify(r, null, 1)); return 0; }
    out(`${r.dry_run ? "dry-run（未写盘；加 --apply 执行）" : "已焚"}：扫描 ${r.scanned} 条，候选 ${r.candidates.length}，已焚 ${r.burned}，无正文跳过 ${r.no_body}`);
    for (const c of r.candidates) out(`  ${c.id}\t${c.session}\t${c.state}\t${c.body_bytes ?? 0}B`);
    return 0;
  }

  // ── 收发：唯一存储 v2，收件人必须是会话 id ──────────────────────────
  const refs: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ref" && args[i + 1]) { const [k, ...v] = args[i + 1].split("="); if (k && v.length) refs[k] = v.join("="); i++; }
    if (args[i] === "--touch" || args[i] === "--touches") { const v = args[i + 1] || ""; if (v) refs.touches = v; i++; }
  }
  try {
    if (sub === "send") {
      // `track:` / `group:` / `session:` 地址先走路由层（§7.2：必须插在 /^ses_/ 判定之前）
      const routed = routeMsgSend(args);
      if (routed !== null) return routed;
      const toFlag = flag(args, "--to");
      const posArgs = positional(args, new Set(["--wake", "--no-wake", "--requires-reply"]));
      // 位置参数的第一个是收件人，除非它其实是 flag 的值（如 --subject 后跟的值不会被 positional 收进来）
      const posTo = posArgs[0];
      const to = normalizeTo(toFlag ?? posTo);
      const fromExplicit = flag(args, "--from");
      if (!to) return toFormatError(toFlag ?? posTo, `dia msg send`);
      // 身份只认 --session / DIA_SESSION_ID / OPENCODE_SESSION_ID。
      // `--from` 仍接受（旧脚本在用），但必须与当前会话一致：
      // 否则任意进程都能把自己伪装成别的会话（发送方身份是审计/回复路由的依据）。
      const from = collab.resolveSessionId(flag(args, "--session") ?? undefined);
      if (fromExplicit && fromExplicit !== from) {
        err(`E_USAGE: --from ${fromExplicit} 与当前会话 ${from} 不一致（身份由 --session/DIA_SESSION_ID 决定，不能伪装）`);
        return 2;
      }
      const kind = (flag(args, "--kind") || "notify") as collab.Kind;
      if (has(args, "--wake") && has(args, "--no-wake")) { err("E_USAGE: --wake 与 --no-wake 只能给一个"); return 2; }
      // 唤醒策略默认按 kind 自动；显式覆盖才落盘（重投沿用）。
      const wake = has(args, "--wake") ? true : has(args, "--no-wake") ? false : undefined;
      const requiresReply = has(args, "--requires-reply") ? true : undefined;
      let classSnapshot: number | undefined;
      // 优先级（v2 语义）：按发送者「doing 任务」的 eff 派生；显式 --class 优先
      const explicitClass = flag(args, "--class");
      if (explicitClass) {
        const m = /^P?([0-3])$/i.exec(explicitClass.trim());
        if (!m) { err(`E_USAGE: --class 必须是 P0..P3`); return 2; }
        classSnapshot = Number(m[1]);
      } else {
        try {
          const dr = plan.derive(task.list());
          const mine = task.list().filter((t) => t.owner === from && t.status === "doing");
          if (mine.length) classSnapshot = Math.min(3, plan.prioIndex(mine.map((t) => dr.byId.get(t.id)?.eff_prio ?? "P99")
            .sort((a, b) => plan.prioIndex(a) - plan.prioIndex(b))[0]));
        } catch { /* 任务账本不可读：不阻断发送 */ }
      }
      const m = collab.send({
        from,
        to,
        kind,
        classSnapshot,
        classWhy: classSnapshot !== undefined ? [`sender doing tasks`] : undefined,
        subject: flag(args, "--subject") || "",
        body: flag(args, "--body"),
        bodyFile: flag(args, "--body-file"),
        refs: Object.keys(refs).length ? refs : undefined,
        requiresReply,
        deadline: flag(args, "--deadline"),
        threadId: flag(args, "--thread"),
        replyTo: flag(args, "--reply-to") || flag(args, "--reply-to-id"),
        idempotencyKey: flag(args, "--idempotency-key"),
        hops: flag(args, "--hops") ? Number(flag(args, "--hops")) : undefined,
        wake,
      });
      if (m.reply_to) { try { collab.markReplied(m.reply_to, m.id); } catch { /* 原消息可能已关闭 */ } }
      const touchPaths = Object.values(refs).flatMap((v) => String(v).split(",")).map((x) => x.trim()).filter(Boolean);
      const overlaps = touchPaths.length ? claims.list({}).filter((c) => touchPaths.includes(c.path) && c.holder !== m.from.session_id) : [];
      if (!asJson) for (const c of overlaps) out(`  ⚠ claim overlap: ${c.path} 由 ${c.holder} 持有（${c.reason || "no reason"}）`);
      return msgOutcome(m, asJson, overlaps.length ? { claim_overlaps: overlaps } : undefined);
    }
    if (sub === "inbox") {
      // 位置参数（旧的 agent 名）已无意义：v1 存储下线后它不再是合法收件箱标识
      if (positional(args).length) return toFormatError(positional(args)[0], "dia msg inbox");
      return collabCli(["in", ...args]);
    }
    if (sub === "ack" || sub === "reply" || sub === "close" || sub === "show") {
      // 旧形态是 `ack <agent> <id>`；现在只接受 <id>（会话由 --session/DIA_SESSION_ID 决定）。
      // 多出来的第二个位置参数一定是旧写法 → 明确报错，不猜哪个是 id。
      // 布尔开关要登记：`reply <id> --new-thread --body x` 里 --new-thread 不吃下一个 token
      const posArgs = positional(args, new Set(["--new-thread", "--json", "--wake", "--no-wake"]));
      if (posArgs.length > 1) {
        err(`E_USAGE: dia msg ${sub} 只接受 <id>（会话由 --session/DIA_SESSION_ID 决定），收到 ${JSON.stringify(posArgs)}`);
        return 2;
      }
      return collabCli([sub, ...args]);
    }
    if (sub === "deliver") {
      // 布尔开关必须登记：`--wake --transport opencode-api` 里 `--wake` 不吃下一个 token
      const posArgs = positional(args, new Set(["--wait", "--force", "--wake", "--no-wake"]));
      // 兼容 `deliver <ses_id> <id>`：第一个参数是收件人
      const to = normalizeTo(flag(args, "--to") ?? (posArgs.length > 1 ? posArgs[0] : undefined));
      const id = posArgs.length > 1 && !has(args, "--to") ? posArgs[1] : posArgs[0];
      if (!to) return toFormatError(flag(args, "--to") ?? posArgs[0], "dia msg deliver");
      if (!id) { err("usage: dia msg deliver <ses_id> <id> [--transport file|tmux|acp|opencode-api] [--wait] [--force] [--wake|--no-wake]"); return 2; }
      const transport = flag(args, "--transport") || "file";
      if (!["file", "tmux", "acp", "opencode-api"].includes(transport)) { err(`E_USAGE: --transport 必须是 file|tmux|acp|opencode-api`); return 2; }
      if (has(args, "--wake") && has(args, "--no-wake")) { err("E_USAGE: --wake 与 --no-wake 只能给一个"); return 2; }
      // 子进程参数：只保留与「投递这一条」有关的 flag（--wait 由子进程自己加）
      // 布尔 flag 一律「只带名字」：`--wake` 后面跟 `--transport X` 时若按取值转发，
      // 会把 `--transport` 当成 `--wake` 的值，子进程直接 E_USAGE（父进程已打印 dispatched）。
      const extra: string[] = [];
      for (const a of ["--force", "--wake", "--no-wake"]) if (has(args, a)) extra.push(a);
      const timeout = flag(args, "--timeout");
      if (timeout && !timeout.startsWith("-")) extra.push("--timeout", timeout);
      const rest = [to, id, ...extra, "--transport", transport];
      if (!has(args, "--wait")) {
        const child = spawnDetachedDelivery(rest);
        out(asJson ? JSON.stringify({ dispatched: true, pid: child.pid, id, to, transport, log: child.log })
          : `dispatched ${id} → ${to}（${transport}，异步 ${child.pid}；日志 ${child.log}）`);
        return 0;
      }
      let r: any;
      if (transport === "acp") {
        r = await msgAcp.deliverAcp(to, id);
        if (!asJson) out(`delivered ${r.id} → ${r.to ?? to} (acp)${r.reply ? `\nreply: ${r.reply.slice(0, 200)}` : ""}`);
      } else if (transport === "tmux") {
        r = tmux.deliver(to, id, { force: has(args, "--force") });
        if (!asJson) out(`delivered ${r.id} → ${r.agent} (${r.pane})`);
      } else if (transport === "opencode-api") {
        // api 通道投递即「入队」：下面不再 waitTerminal（默认 resume:false，目标会话可能根本不跑）
        r = collab.deliverApi(to, id, {
          wake: has(args, "--wake") ? true : has(args, "--no-wake") ? false : undefined,
        });
        if (!r.ok) { if (asJson) out(JSON.stringify(r)); err(`E_API_DELIVER: ${r.reason || "unknown"}`); return 1; }
        if (!asJson) out(`delivered ${r.id} → ${r.session} (opencode-api, ${r.reason || "ok"})`);
        out(asJson ? JSON.stringify({ ...r, state: collab.get(to, id).state }) : `state=${collab.get(to, id).state}`);
        return 0;
      } else {
        // file：只记事实（落盘即送达；不注入终端）
        r = collab.markDelivered(to, id);
        if (!asJson) out(`delivered ${r.id} → ${r.to.session_id} (file)`);
      }
      const finalState = await waitTerminal(id, Number(flag(args, "--timeout") || process.env.DIA_MSG_WAIT_MS || 600_000));
      if (asJson) out(JSON.stringify({ ...r, state: finalState }));
      else out(`state=${finalState}${finalState === "timeout" ? "（仍在处理，可 dia msg show <id> 查看）" : ""}`);
      return finalState === "timeout" ? 7 : 0;
    }
  } catch (e: any) {
    const m = e?.message || String(e);
    err(m);
    if (m.startsWith("E_NOT_FOUND")) return 21;
    if (m.startsWith("E_STATE") || m.startsWith("E_HOPS") || m.startsWith("E_RECIPIENT")) return 22;
    if (m.startsWith("E_USAGE") || m.startsWith("E_SESSION") || m.startsWith("E_NO_SESSION") || m.startsWith("E_LEGACY") || m.startsWith("E_KIND")) return 2;
    return 31;
  }
  err(`E_USAGE: 未知子命令 ${sub}（dia msg --help 看全部可用命令）`);
  return 2;
}

async function claimsCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  const session = flag(args, "--session");
  try {
    if (sub === "claim") {
      const path = positional(args)[0];
      if (!path) { err("usage: dia claim <path> [--reason R] [--ttl 4h] [--session S] [--track tr-x] [--lease exclusive|shared] [--worktree PATH] [--json]"); return 2; }
      const leaseRaw = flag(args, "--lease");
      if (leaseRaw !== undefined && leaseRaw !== "exclusive" && leaseRaw !== "shared") { err("E_USAGE: --lease 只能是 exclusive 或 shared"); return 2; }
      const r = claims.claim(path, {
        reason: flag(args, "--reason"),
        ttl: flag(args, "--ttl"),
        session,
        track: flag(args, "--track"),
        lease: leaseRaw as any,
        worktree: flag(args, "--worktree"),
      });
      if (asJson) out(JSON.stringify(r, null, 1));
      else {
        out(`claimed ${r.claim.id}  ${r.claim.scope}:${r.claim.path}  holder=${r.claim.holder}  expires=${r.claim.expires_at}` +
          `${r.claim.track ? `  track=${r.claim.track}` : ""}${r.claim.lease ? `  lease=${r.claim.lease}` : ""}`);
        for (const o of r.overlaps) out(`  ⚠ overlap: ${o.holder} (${o.reason || "no reason"}) expires=${o.expires_at}`);
      }
      return 0;
    }
    if (sub === "claims") {
      if (has(args, "--gc")) {
        const r = claims.compact({ days: Number(flag(args, "--days") || 7) });
        out(asJson ? JSON.stringify(r, null, 1) : `claims gc: before=${r.before} after=${r.after} dropped=${r.dropped}`);
        return 0;
      }
      const mine = has(args, "--mine") ? collab.resolveSessionId(session) : undefined;
      const rows = claims.list({ all: has(args, "--all"), mine });
      out(asJson ? JSON.stringify(rows, null, 1)
        : rows.map((c) => `${c.path}\t${c.holder}\t${c.reason || ""}\t${c.expires_at}${claims.isActive(c) ? "" : "\t(expired)"}`).join("\n") || "(none)");
      return 0;
    }
    if (sub === "unclaim") {
      const target = positional(args)[0];
      if (!target) { err("usage: dia unclaim <path|id> [--force] [--session S]"); return 2; }
      const c = claims.unclaim(target, { session, force: has(args, "--force") });
      out(asJson ? JSON.stringify(c, null, 1) : `released ${c.id}  ${c.scope}:${c.path}`);
      return 0;
    }
  } catch (e: any) {
    const m = e?.message || String(e);
    err(m);
    if (m.startsWith("E_NO_SESSION") || m.startsWith("E_USAGE") || m.startsWith("E_CLAIM_PATH")) return 2;
    if (m.startsWith("E_CLAIM_LEASE")) return 44;
    if (m.startsWith("E_CLAIM_OWNER")) return 22;
    if (m.startsWith("E_CLAIM:")) return 21;
    return 31;
  }
  err("usage: dia claim|claims|unclaim ...");
  return 2;
}

/** 数据根迁移（取代 install.sh --migrate）：只搬数据子目录，合并同名目录，失败计数退 1。 */
function migrateCli(argv: string[]): number {
  const sub = positional(argv)[0];
  if (sub !== "data") { err("usage: dia migrate data [--from DIR] [--dry-run]"); return 2; }
  const from = flag(argv, "--from") || join(homedir(), ".local", "share", "dia");
  const to = paths.diaHome();
  const dry = has(argv, "--dry-run");
  const subs = ["personas", "msg", "collab", "agents", "state", "cache", "job", "runs", "audit", "tasks", "ingest", "runtime", "eval", "backups"];
  if (!existsSync(from)) { out(`无需迁移：${from} 不存在`); return 0; }
  let moved = 0, failed = 0;
  for (const d of subs) {
    const src = join(from, d);
    if (!existsSync(src)) continue;
    const dest = join(to, d);
    if (existsSync(dest)) {
      if (dry) { out(`[dry-run] merge ${src} → ${dest}`); moved++; continue; }
      try { cpSync(src, dest, { recursive: true, force: true }); rmSync(src, { recursive: true, force: true }); moved++; }
      catch (e: any) { failed++; err(`! 合并失败 ${src} → ${dest}：${e?.message || e}`); }
    } else {
      if (dry) { out(`[dry-run] mv ${src} → ${dest}`); moved++; continue; }
      try { mkdirSync(to, { recursive: true }); renameSync(src, dest); moved++; }
      catch (e: any) { failed++; err(`! 迁移失败 ${src}：${e?.message || e}`); }
    }
  }
  out(`migrate data：处理 ${moved} 个子目录，失败 ${failed}（${from} → ${to}）`);
  return failed ? 1 : 0;
}

/** persona 装完/切换后 best-effort 建索引：索引是派生物，不该等人手跑（失败只提示，不阻断）。 */
async function autoIndexPersona(id: string) {
  try {
    const sc = scope.current(id);
    if (!sc?.knowledgeRoot) return;
    if ((await indexStatus(sc.knowledgeRoot)).state === "ok") return;
    await buildIndex(sc.knowledgeRoot);
    out(`  ↳ 已建知识索引：${sc.knowledgeRoot}`);
  } catch (e: any) {
    err(`warn: 知识索引未建（${e?.message || e}）；可稍后运行 dia kb index --persona ${id}`);
  }
}

/** dia job migrate --from <legacy 根> [--to DIR] [--dry-run]：逐条重建到当前根，校验后清旧根。 */
function jobMigrate(argv: string[]): number {
  const from = flag(argv, "--from");
  const to = flag(argv, "--to") || jobRootResolved();
  const dry = has(argv, "--dry-run");
  if (!from) { err("usage: dia job migrate --from <legacy job root> [--to DIR] [--dry-run]"); return 2; }
  if (resolvePath(from) === resolvePath(to)) { err("E_USAGE: --from 与 --to 相同"); return 2; }
  const regFile = join(from, "tasks", "registry.json");
  if (!existsSync(regFile)) { err(`E_NOT_FOUND: ${regFile}`); return 2; }
  let tasks: Record<string, any> = {};
  try { tasks = JSON.parse(readFileSync(regFile, "utf8")).tasks || {}; } catch (e: any) { err(`E_MANIFEST: 读不了 ${regFile}（${e?.message || e}）`); return 2; }
  let ok = 0, skipped = 0, failed = 0;
  const ephemeral = /\/(var\/folders|tmp|private\/var\/folders|run\/user|dev\/shm)\//;
  for (const [name, t] of Object.entries<any>(tasks)) {
    const cmd = String(t?.cmd || "");
    if (!cmd) { skipped++; out(`- ${name}: 跳过（无 cmd）`); continue; }
    if (ephemeral.test(cmd)) { skipped++; out(`- ${name}: 跳过（cmd 含临时路径，疑似测试污染）`); continue; }
    if (cmd.includes(`${from}/tasks/`)) { skipped++; out(`- ${name}: 跳过（cmd 指向旧根脚本）`); continue; }
    if (dry) { ok++; out(`- ${name}: 将迁移（${t.type || "periodic"} ${t.interval && t.interval !== "-" ? t.interval + "s" : t.calendar || "-"}）`); continue; }

    const args = ["install", name, "--desc", String(t.desc || "migrated from legacy root"), "--cmd", cmd, "--type", String(t.type || "periodic")];
    if (t.interval && String(t.interval) !== "-") args.push("--interval", String(t.interval));
    if (t.calendar && String(t.calendar) !== "-") args.push("--calendar", String(t.calendar));
    if (t.weekdays && String(t.weekdays) !== "-") args.push("--weekdays", String(t.weekdays));
    if (t.label && String(t.label).startsWith("local.dia-job-")) args.push("--label", String(t.label));
    let r = runJobCapture(args, { root: to });
    if (r.status === 4) r = runJobCapture([...args, "--allow-unstable"], { root: to });
    if (r.status !== 0) { failed++; out(`- ${name}: 新根安装失败（${(r.stderr || r.stdout || "").trim().split("\n")[0] || `exit ${r.status}`}）`); continue; }
    // 校验：新根 registry 里确实有这条，再清旧根（uninstall 自带 plist 归属校验）
    let inNew = false;
    try { inNew = Boolean(JSON.parse(readFileSync(join(to, "tasks", "registry.json"), "utf8")).tasks?.[name]); } catch { /* ignore */ }
    if (!inNew) { failed++; out(`- ${name}: 新根校验失败（registry 无该条）`); continue; }
    const u = runJobCapture(["uninstall", name], { root: from });
    if (u.status !== 0) { failed++; out(`- ${name}: 旧根清理失败（${(u.stderr || u.stdout || "").trim().split("\n")[0]}）`); continue; }
    ok++; out(`- ${name}: 已迁移`);
  }
  out(`migrate: ok=${ok} skipped=${skipped} failed=${failed}（${from} → ${to}${dry ? " [dry-run]" : ""}）`);
  return failed ? 1 : 0;
}

async function collabCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  const session = flag(args, "--session");
  const refs: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ref" && args[i + 1]) {
      const [k, ...v] = args[i + 1].split("=");
      if (k && v.length) refs[k] = v.join("=");
      i++;
    }
  }
  const touchPaths = [...flags(args, "--touch"), ...(flag(args, "--touches") || "").split(",")]
    .map((x) => x.trim()).filter(Boolean);
  if (touchPaths.length) refs.touches = touchPaths.join(",");
  const refPaths = (m: collab.MessageV2) => [
    ...(m.refs?.touches || "").split(","),
    ...(m.refs?.path ? [m.refs.path] : []),
  ].map((x) => x.trim()).filter(Boolean);
  const view = (m: collab.MessageV2) => ({ ...m, class: m.class_snapshot !== undefined ? msgPriority.className(m.class_snapshot) : undefined, body: collab.bodyOf(m) });
  const print = (m: collab.MessageV2) => {
    out(`${m.id}\t[${m.state}]${m.class_snapshot !== undefined ? `[${msgPriority.className(m.class_snapshot)}]` : ""}\t${m.subject}`);
    out(`  from: ${m.from.display_name || m.from.session_id} (${m.from.session_id})`);
    out(`  to:   ${m.to.display_name || m.to.session_id} (${m.to.session_id})`);
    out(`  kind: ${m.kind}${m.requires_reply ? "  需回复" : ""}${m.deadline ? `  deadline=${m.deadline}` : ""}  thread=${m.thread_id}#${m.seq}`);
    if (m.refs && Object.keys(m.refs).length) out(`  refs: ${Object.entries(m.refs).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    const touches = refPaths(m);
    if (touches.length) {
      const held = claims.list({}).filter((c) => touches.includes(c.path) && c.holder !== m.to.session_id);
      for (const c of held) out(`  ⚠ claim: ${c.path} 由 ${c.holder} 持有（${c.reason || "no reason"}）`);
    }
    const body = collab.bodyOf(m);
    if (m.burned_at) {
      out(`  🔥 正文已焚（${m.burn_reason || "?"}，${m.burned_at}）sha256=${(m.body_sha256 || "").slice(0, 12) || "-"} 原长=${m.body_bytes ?? 0}B`);
    }
    if (body) {
      const max = 4000;
      const shown = body.length > max ? `${body.slice(0, max)}\n  …（正文 ${body.length} 字符，完整看 dia show ${m.id}）` : body;
      out(shown.split("\n").map((l) => `  ${l}`).join("\n"));
    } else if (m.body_ref) {
      out("  ⚠️ 正文文件缺失（bodies/ 下找不到）");
    }
    if (m.body_missing) out("  ⚠️ 旧消息正文缺失（迁移时源文件已不存在）");
    if (m.legacy) out("  （旧消息只读，不能 ack/reply/close）");
    else out(`  处理: dia ack ${m.id} | dia reply ${m.id} --body "..." | dia close ${m.id} --reason done`);
    out("");
  };
  try {
    if (sub === "group") return routeGroupCli(args);
    const personaId = flag(args, "--persona") || process.env.DIA_PERSONA || undefined;
    if (sub === "status") {
      const s = defaultMsg.status(personaId);
      const obsInterval = observer.jobInterval();
      // #295：registry 有登记 ≠ 调度器里还在；两个任务都要按「载体是否在位」如实报告
      const upkeep = observer.jobState("msg-upkeep");
      if (asJson) out(JSON.stringify({ ...s, observer: { interval: obsInterval ?? null }, upkeep }, null, 1));
      else {
        out(`enabled: ${s.enabled}${s.reason ? `  (${s.reason})` : ""}`);
        out(`observer: ${obsInterval ? `job=${obsInterval}s` : "未注册（dia collab enable）"}`);
        out(
          `msg-upkeep: ${upkeep.carrier
            ? `job=${upkeep.interval ?? "?"}s`
            : upkeep.registered
              ? "⚠ 已登记但调度载体缺失（修复：dia collab enable）"
              : "⚠ 未注册（修复：dia collab enable）"}`,
        );
        out(`kit: ${s.kit_installed || "(not installed)"}  source=${s.kit_dir}`);
        out(`config: ${s.config_file}`);
        if (s.disabled_personas.length) out(`disabled personas: ${s.disabled_personas.join(", ")}`);
      }
      return 0;
    }
    if (sub === "enable" || sub === "disable") {
      const c = defaultMsg.setEnabled(sub === "enable", personaId);
      let removed: string[] = [];
      if (sub === "disable" && !personaId) {
        try { removed = kit.remove("dia-msg").removed; }
        catch (e: any) {
          if (!String(e?.message || e).startsWith("E_NOT_INSTALLED")) err(`warn: 移除 dia-msg kit 失败：${e?.message || e}`);
        }
      }
      const kitInfo = sub === "enable" ? defaultMsg.ensure(personaId, { force: true }) : null;
      // 两个任务都要校正：`a() || b()` 会在 a 报错时跳过 b（实际踩到 msg-upkeep 从此不再自愈）
      const jobWarns = sub === "enable" ? [observer.ensureJob(), observer.ensureUpkeepJob()].filter(Boolean) as string[] : [];
      const jobWarn = jobWarns.length ? jobWarns.join("；") : null;
      // enable 顺手跑一次 tick：board.interval_s 立即对齐 job（否则要等下一个调度周期，doctor 会先报「不一致」）
      if (sub === "enable" && !jobWarn) {
        try { observer.observe({}); } catch (e: any) { err(`warn: 观察器首刷失败（${e?.message || e}）；稍后 dia collab observe`); }
        // 顺手清一次终态正文（幂等）：重启后不用等第一个 300s 周期，遗留的危险品当场收掉
        try { collab.sweepBurn(); } catch (e: any) { err(`warn: 终态正文清扫失败（${e?.message || e}）；稍后 dia msg burn --apply`); }
      }
      if (sub === "disable" && !personaId) observer.removeJob();
      out(asJson ? JSON.stringify({ ...c, removed, kit: kitInfo, job: jobWarn ? { ok: false, reason: jobWarn } : { ok: true } }, null, 1)
        : `${sub}d: enabled=${c.enabled}${c.disabled_personas.length ? ` disabled_personas=${c.disabled_personas.join(",")}` : ""}` +
          (removed.length ? `  removed=${removed.length}` : "") +
          (kitInfo ? (kitInfo.ok ? `  kit=${kitInfo.kit}` : `  ⚠ ${kitInfo.reason}`) : "") +
          (jobWarn ? `  ⚠ 观察器定时未校正：${jobWarn}（重跑 dia collab enable 或设 DIA_BIN）` : ""));
      // enable 装不上内置 kit 时必须非 0：否则 CI/脚本无法判断「消息能力是否真的可用」
      if (kitInfo && !kitInfo.ok) return 32;
      return 0;
    }
    if (sub === "board" || sub === "observe") {
      const allowed = sub === "observe"
        ? ["--once", "--interval", "--now", "--json"]
        : ["--cached", "--refresh", "--now", "--json"];
      const daemonFlags = ["--watch", "--daemon", "--follow"];
      for (const a of args) {
        if (!a.startsWith("--")) continue;
        if (daemonFlags.includes(a)) { err("E_NO_DAEMON: dia 无常驻设计；定时请用 dia job install（observe 恒为一次性）"); return 2; }
        if (!allowed.includes(a)) { err(`E_USAGE: 未知参数 ${a}（允许：${allowed.join(" ")}）`); return 2; }
      }
      const nowRaw = flag(args, "--now");
      const now = nowRaw ? new Date(nowRaw) : undefined;
      if (now && Number.isNaN(now.getTime())) { err("E_USAGE: 非法 --now"); return 2; }

      const outBoard = (b: any, meta?: any) => {
        const payload = meta ? { ...b, ...meta } : b;
        if (asJson) { out(JSON.stringify(payload, null, 1)); return; }
        const f = (v: number | null | undefined) => v === null || v === undefined ? "-" : String(v);
        const tag = meta?.missing ? "  missing" : meta?.stale ? `  快照 ${Math.round((meta.age_ms || 0) / 60000)} 分钟前（可能过期）` : "";
        out(`board ${b?.generated_at || "-"}  open=${b?.open ?? 0}  P0=${b?.p0 ?? 0}  P1=${b?.p1 ?? 0}  undelivered=${b?.undelivered ?? 0}  oldest=${b?.oldest_age_ms ?? 0}ms${tag}`);
        if (b?.top?.length) { out("top:"); for (const t of b.top) out(`  P${t.class}\t${t.id}\t${t.subject}\t${t.age_ms}ms`); }
        if (b?.escalations) out(`escalations: ${b.escalations}（详见 ~/.dia/collab/escalations.jsonl）`);
      };

      if (sub === "observe") {
        const intervalSec = flag(args, "--interval") === undefined ? undefined : Number(flag(args, "--interval"));
        if (intervalSec !== undefined && (!Number.isInteger(intervalSec) || intervalSec < observer.MIN_INTERVAL_S || intervalSec > observer.MAX_INTERVAL_S)) {
          err(`E_USAGE: --interval 必须是 ${observer.MIN_INTERVAL_S}-${observer.MAX_INTERVAL_S} 的整数秒`); return 2;
        }
        outBoard(observer.observe({ now, intervalSec }));
        return 0;
      }

      if (has(args, "--refresh")) { outBoard(observer.observe({ now })); return 0; }
      const st = observer.readBoardState({ now });
      if (has(args, "--cached") && st.missing) {
        if (asJson) out(JSON.stringify({ board: null, missing: true, stale: true }, null, 1));
        else out("(no board cache；先跑 dia collab observe)");
        return 3;
      }
      outBoard(st.board, { stale: st.stale, age_ms: st.age_ms, missing: st.missing, persisted: st.persisted });
      return 0;
    }
    if (sub === "stats") {
      const nowRaw = flag(args, "--now");
      const now = nowRaw ? new Date(nowRaw) : undefined;
      if (now && Number.isNaN(now.getTime())) { err("E_USAGE: 非法 --now"); return 2; }
      const by = flag(args, "--by") as "session" | "pair" | "class" | undefined;
      if (by && !["session", "pair", "class"].includes(by)) { err("E_USAGE: --by 必须是 session|pair|class"); return 2; }
      const st = collab.messageStats({ since: flag(args, "--since"), by, now });
      if (asJson) { out(JSON.stringify(st, null, 1)); return 0; }
      const f = (v: number | null | undefined) => v === null || v === undefined ? "-" : String(v);
      out(`cohort ${st.since} → ${st.as_of}  total=${st.cohort.total}`);
      out(`  delivered=${f(st.cohort.delivered_rate)}  exposed=${f(st.cohort.exposed_rate)}  ack=${f(st.cohort.ack_rate)}  reply=${f(st.cohort.reply_rate)}`);
      out(`  deliver_lag median=${f(st.cohort.deliver_lag_ms.median)}ms p90=${f(st.cohort.deliver_lag_ms.p90)}ms  (n=${st.cohort.deliver_lag_ms.n})`);
      out(`  reply_latency median=${f(st.cohort.reply_latency_ms.median)}ms p90=${f(st.cohort.reply_latency_ms.p90)}ms  (n=${st.cohort.reply_latency_ms.n}, censored=${st.cohort.reply_latency_ms.censored})`);
      out(`backlog count=${st.backlog.count} oldest=${st.backlog.oldest_age_ms}ms orphan=${st.backlog.orphan}`);
      if (st.groups.length) { out("by " + (by || "session") + ":"); for (const g of st.groups) out(`  ${g.key}\ttotal=${g.total}\treplied=${g.replied}\treply_median=${f(g.reply_latency_ms)}ms`); }
      return 0;
    }
    if (sub === "whoami") {
      const rec = collab.whoami({ session, name: flag(args, "--name") });
      out(asJson ? JSON.stringify(rec, null, 1) : `${rec.session_id}\t${rec.display_name}\t${rec.host}\t${rec.cwd}`);
      return 0;
    }
    if (sub === "in") {
      try { exposeScan.scanExposed(); } catch { /* 降级：扫描失败不影响收件箱 */ }
      const sid = collab.resolveSessionId(session);
      collab.whoami({ session: sid });
      const classes = (flag(args, "--class") || "").split(",").map((x) => x.trim().toUpperCase()).map((x) => {
        const m = /^P([0-3])$/.exec(x); return m ? Number(m[1]) : null;
      }).filter((n): n is number => n !== null);
      const opts = {
        unread: has(args, "--unread"), all: has(args, "--all"), includeAcked: has(args, "--include-acked"),
        includeArchived: has(args, "--include-archived"), includeFyi: has(args, "--include-fyi"),
        limit: Number(flag(args, "--limit") || 0),
        sort: (flag(args, "--sort") === "arrival" ? "arrival" : "priority") as "arrival" | "priority",
        classes: classes.length ? classes : undefined,
      };
      const before = collab.inbox(sid, opts);
      const willMark = !has(args, "--no-mark");
      const stamp = new Date().toISOString();
      // 展示层先反映「即将送达」，真正落盘在 print 成功之后（EPIPE/截断不算送达）
      const shown = willMark
        ? before.map((m) => (m.state === "pending" && !m.delivered_at ? { ...m, state: "delivered" as const, delivered_at: stamp } : m))
        : before;
      if (asJson) out(JSON.stringify(shown.map(view), null, 1));
      else if (!shown.length) out("(empty)");
      else shown.forEach(print);
      if (willMark) {
        const pending = before.filter((m) => !m.delivered_at && m.state === "pending").map((m) => m.id);
        if (pending.length) collab.markDeliveredBatch(sid, pending);
      }
      if (has(args, "--expose") && before.length) collab.markExposed(sid, before.map((m) => m.id));
      // 记录「本机跑过收件箱」：doctor 用它区分「没人开工」与「读了但没读这条」
      msgEvents.log({ event: "inbox.checked", msg_id: "-", actor: sid, latency_ms: before.length });
      return 0;
    }
    if (sub === "out") {
      // `--to track:…|group:…|session:…`、位置参数地址先走路由层（§7.2：必须先于收件人校验）
      const routed = routeMsgSend(args);
      if (routed !== null) return routed;
      // 路由不到 → 按会话 id 投递；收件人校验与 `dia msg send` 同一口径（非 ses_* 一律 E_USAGE）
      const toFlagOut = flag(args, "--to");
      const posOut = positional(args)[0];
      const rawTo = toFlagOut ?? posOut;
      if (!rawTo) { err("usage: dia out --to <session_id> --subject S (--body B|--body-file F) [--kind K]"); return 2; }
      const to = normalizeTo(rawTo);
      if (!to) return toFormatError(rawTo, "dia out");
      const kind = (flag(args, "--kind") || "notify") as collab.Kind;
      const wake = has(args, "--wake") ? true : has(args, "--no-wake") ? false : undefined;
      const requiresReply = has(args, "--requires-reply") ? true : undefined;
      const senderId = collab.resolveSessionId(session);
      const baseInfo = (() => {
        try {
          const tasks = task.list();
          const dr = plan.derive(tasks);
          const mine = tasks.filter((t) => t.owner === senderId && t.status === "doing");
          if (!mine.length) return { base: 2, why: "无 doing 任务" };
          const best = mine.map((t) => dr.byId.get(t.id)?.eff_prio ?? "P99")
            .sort((a, b) => plan.prioIndex(a) - plan.prioIndex(b))[0];
          return { base: Math.min(3, plan.prioIndex(best)), why: `doing eff=${best}` };
        } catch { return { base: 2, why: "任务账本不可读" }; }
      })();
      const cls = msgPriority.classify({
        base: baseInfo.base, kind,
        requiresReply: requiresReply ?? kind === "question",
        hops: flag(args, "--hops") ? Number(flag(args, "--hops")) : 0,
        deadline: flag(args, "--deadline"),
      });
      const m = collab.send({
        from: senderId,
        to,
        kind,
        classSnapshot: cls.cls,
        classWhy: [...cls.why, baseInfo.why],
        subject: flag(args, "--subject") || "",
        body: flag(args, "--body"),
        bodyFile: flag(args, "--body-file"),
        refs: Object.keys(refs).length ? refs : undefined,
        requiresReply,
        deadline: flag(args, "--deadline"),
        threadId: flag(args, "--thread"),
        replyTo: flag(args, "--reply-to"),
        idempotencyKey: flag(args, "--idempotency-key"),
        hops: flag(args, "--hops") ? Number(flag(args, "--hops")) : undefined,
        wake,
      });
      if (m.reply_to) { try { collab.markReplied(m.reply_to, m.id); } catch { /* 原消息可能已关闭/迁移 */ } }
      const overlaps = claims.list({}).filter((c) => touchPaths.includes(c.path) && c.holder !== m.from.session_id);
      if (asJson) out(JSON.stringify(overlaps.length ? { ...m, claim_overlaps: overlaps } : m, null, 1));
      else {
        const nt = m.notify ? `\tnotified=${m.notify.channel}${m.notify.reason ? `(${m.notify.reason})` : ""}` : "";
  // queued 的语义提示单独一段，避免破坏既有 `(queued)` 断言
  const ntHint = m.notify?.reason === "queued" ? `\t未唤醒/未消费` : "";
        out(`${m.id}\t${m.thread_id}#${m.seq}\t${m.from.session_id} → ${m.to.session_id}\t${m.kind}\t${m.subject}${nt}${ntHint}`);
        for (const c of overlaps) out(`  ⚠ claim overlap: ${c.path} 由 ${c.holder} 持有（${c.reason || "no reason"}）`);
      }
      return 0;
    }
    if (sub === "ack") {
      const id = positional(args)[0];
      if (!id) { err("usage: dia ack <id> [--session S]"); return 2; }
      const m = collab.ack(collab.resolveSessionId(session), id);
      out(asJson ? JSON.stringify(m) : `${m.id}\t${m.state}`);
      return 0;
    }
    if (sub === "reply") {
      const id = positional(args, new Set(["--new-thread", "--json", "--wake", "--no-wake"]))[0];
      const body = flag(args, "--body") ?? (flag(args, "--body-file") ? readFileSync(flag(args, "--body-file")!, "utf8") : undefined);
      if (!id || body === undefined) { err("usage: dia reply <id> --body B|--body-file F [--session S] [--new-thread] [--wake|--no-wake]"); return 2; }
      if (has(args, "--wake") && has(args, "--no-wake")) { err("E_USAGE: --wake 与 --no-wake 只能给一个"); return 2; }
      const r = collab.reply(collab.resolveSessionId(session), id, body, Object.keys(refs).length ? refs : undefined, {
        newThread: has(args, "--new-thread"),
        wake: has(args, "--wake") ? true : has(args, "--no-wake") ? false : undefined,
      });
      out(asJson ? JSON.stringify(r) : `${r.reply.id}\t${r.reply.thread_id}#${r.reply.seq}\t${r.reply.from.session_id} → ${r.reply.to.session_id}`);
      return 0;
    }
    if (sub === "close") {
      const id = positional(args)[0];
      const reason = flag(args, "--reason");
      if (!id || !reason) { err("usage: dia close <id> --reason done|dropped|duplicate|escalated|no-follow-on [--session S]"); return 2; }
      const m = collab.close(collab.resolveSessionId(session), id, reason);
      out(asJson ? JSON.stringify(m) : `${m.id}\t${m.state}\t${m.closure_reason}`);
      return 0;
    }
    if (sub === "show") {
      const id = positional(args)[0];
      if (!id) { err("usage: dia show <id> [--json]"); return 2; }
      const m = collab.show(id);
      if (asJson) out(JSON.stringify(view(m), null, 1));
      else print(m);
      return 0;
    }
  } catch (e: any) {
    const m = e?.message || String(e);
    // #290：thread 满 3 次往返的拒绝必须**明确**（exit 2 + stdout 中文指引），
    // 不能混进 E_STATE/E_RECIPIENT 那类 22 里让发送方以为「已经回复了」。
    if (m.startsWith("E_HOPS")) { out(THREAD_FULL_HINT); err(m); return 2; }
    err(m);
    if (m.startsWith("E_NOT_FOUND")) return 21;
    if (m.startsWith("E_STATE") || m.startsWith("E_HOPS") || m.startsWith("E_RECIPIENT")) return 22;
    if (m.startsWith("E_USAGE") || m.startsWith("E_SESSION") || m.startsWith("E_NO_SESSION") || m.startsWith("E_LEGACY") || m.startsWith("E_KIND")) return 2;
    return 31;
  }
  err("usage: dia collab status|enable|disable [--persona ID] | dia whoami | dia in [--unread] | dia out --to S … | dia ack|reply|close|show <id>");
  return 2;
}

async function teamCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  const id = positional(args)[0];
  try {
    if (sub === "run") {
      if (!id) { err("missing task id"); return 2; }
      if (has(args, "--mock")) {
        const dir = team.runMock(id);
        out(asJson ? JSON.stringify({ task: id, dir }) : `awaiting_acceptance: ${dir}`);
        return 0;
      }
      if (has(args, "--acp") || has(args, "--dsh")) {
        const ws = flag(args, "--workspace");
        if (!ws) { err("--workspace required with --acp/--dsh"); return 2; }
        const r = has(args, "--dsh") ? await team.runDsh(id, ws) : await team.runAcp(id, ws);
        out(asJson ? JSON.stringify({ task: id, dir: r.dir, verify: r.verify, escalated: !!r.escalated })
          : (r.escalated ? `escalated: ${r.dir}` : `awaiting_acceptance: ${r.dir}`));
        return r.escalated ? 30 : 0;
      }
      err("use --mock or --acp|--dsh --workspace <dir>");
      return 33;
    }
    if (sub === "gate" || sub === "accept" || sub === "reject") {
      if (!id) { err(`usage: dia team ${sub} <task-id>${sub === "accept" ? " [--note ...] [--pr N [--repo R] [--merge]]" : ""}`); return 2; }
    }
    if (sub === "gate") {
      const g = team.gate(id);
      out(asJson ? JSON.stringify(g) : (g.ok ? "gate ok" : "gate fail: " + g.reason));
      return g.ok ? 0 : 30;
    }
    if (sub === "accept") {
      const t = team.accept(id, flag(args, "--note"), { pr: flag(args, "--pr"), repo: flag(args, "--repo"), merge: has(args, "--merge") });
      out(asJson ? JSON.stringify(t) : `${t.id} -> accepted`);
      return 0;
    }
    if (sub === "next") {
      const rows = propose({
        depsPath: flag(args, "--deps"),
        hypothesesPath: flag(args, "--hypotheses"),
        limit: flag(args, "--limit") ? Number(flag(args, "--limit")) : 3,
      });
      if (asJson) out(JSON.stringify(rows, null, 1));
      else for (const p of rows) {
        out(`- [${p.severity}] ${p.title}  (score ${p.score}, cost ${p.cost})`);
        out(`  why: ${p.why}`);
        for (const e of p.evidence) out(`  · ${e}`);
      }
      return 0;
    }
    if (sub === "reject") {
      const t = team.reject(id, flag(args, "--reason") || "");
      out(asJson ? JSON.stringify(t) : `${t.id} -> rejected`);
      return 0;
    }
  } catch (e: any) { err(e?.message || String(e)); return 30; }
  err("usage: dia team run|gate|accept|reject");
  return 2;
}

/** remove 的第一个位置参数（跳过白名单 flag；`--json` 不吞后面的 id）。 */
function removeId(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") continue;
    if (a === "--version") { i++; continue; }
    if (a.startsWith("--")) continue;
    return a;
  }
  return undefined;
}

/** remove 的参数白名单：只允许 `--version <ver>` 与 `--json`；未知/缺值/空值先报 E_USAGE。 */
function removeArgError(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") continue;
    if (a === "--version") {
      const v = args[i + 1];
      if (v === undefined || v === "" || v.startsWith("--")) return `E_USAGE: 未知参数 ${a}（缺少值）`;
      i++;
      continue;
    }
    if (a.startsWith("--")) return `E_USAGE: 未知参数 ${a}`;
  }
  return null;
}

// access 行统一渲染（#294）：dry-run / --check 只读模式下不得写成「追加」（假动作陈述，
// 与「假成功」同类误导）。只读 → 「将追加 …（dry-run，未写盘）」；真写 → 原文案 + 实际路径。
function accessLine(a: { added: number; skipped: number; root: string | null }, dry: boolean): string {
  return dry
    ? `  access: 将追加 ${a.added} 条（跳过 ${a.skipped}）→ ${a.root}（dry-run，未写盘）`
    : `  access: 追加 ${a.added} 条（跳过 ${a.skipped}）→ ${a.root}`;
}

async function personaCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  if (sub === "add") {
    const id = positional(args)[0];
    const from = flag(args, "--from") || id;
    if (!from) { err("missing --from"); return 2; }
    try {
      const r = persona.install(from, { ref: flag(args, "--ref"), host: flag(args, "--host"), home: flag(args, "--home"), dryRun: has(args, "--dry-run"), force: has(args, "--force"), rehome: has(args, "--rehome") });
      out(asJson ? JSON.stringify(r) : `installed ${r.id}@${r.version} -> ${r.rendered.join(", ") || "(dry-run)"}` +
        (r.overwrites?.length ? `\n  ⚠ 覆盖 ${r.overwrites.length} 个已存在产物（已备份）：${r.overwrites.join(", ")}` : "") +
        (r.retired?.length ? `\n  ↳ 已备份并清理旧 HOME 产物：${r.retired.join(", ")}` : "") +
        (r.retiredKept?.length ? `\n` + persona.retireKeptWarnings(r.retiredKeptDetail ?? r.retiredKept.map((p: string) => ({ path: p, kept: "user-edited" }))).map((w: string) => `  ⚠ ${w}`).join("\n") : "") +
        (r.msgKit && !r.msgKit.ok ? `\n  ⚠ dia-msg 未启用：${r.msgKit.reason}` : ""));
      for (const w of r.access?.warnings ?? []) if (!asJson) out(`  ⚠ ${w}`);
      if (!asJson && r.access?.declared) out(accessLine(r.access, has(args, "--dry-run")));
      if (!has(args, "--dry-run")) await autoIndexPersona(r.id);
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      const msg = e?.message || "";
      if (msg.startsWith("E_USAGE")) return 2;
      if (msg.startsWith("E_CONFLICT") || msg.startsWith("E_MANIFEST") || msg.startsWith("E_LOCKED")) return 32;
      if (msg.startsWith("E_HOST")) return 33;
      return 31;
    }
  }
  if (sub === "list") {
    const rows = persona.list();
    out(asJson ? JSON.stringify(rows, null, 1) : rows.map((r) => `${r.id}: ${r.versions.join(", ")}`).join("\n") || "(none)");
    return 0;
  }
  if (sub === "verify") {
    const id = positional(args)[0];
    if (!id) { err("missing id"); return 2; }
    try {
      const r = persona.verify(id, flag(args, "--version"));
      out(asJson ? JSON.stringify(r) : `${r.ok ? "ok" : "MISMATCH"} ${r.dir}${r.ok ? "" : `\n  - ${r.issues.join("\n  - ")}`}`);
      return r.ok ? 0 : 1;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      return 31;
    }
  }
  if (sub === "use") {
    const spec = positional(args)[0];
    if (!spec) { err("usage: dia persona use <id>[@<version>] [--latest] [--reason R]"); return 2; }
    const [id, ver] = spec.split("@");
    try {
      const resolved = ver ? persona.resolveVersion(id, ver) : null;
      // access 校验必须先于切指针：失败是 E_MANIFEST（32），不能降级成 warn 后 exit 0。
      // 目标版本用 active.installedVersions（semver + 安装时间比较）解析——
      // 与 active.use() 内部同一口径；persona.list() 是字符串排序（0.9.0 > 0.10.0）会分叉。
      const installed = active.installedVersions(id);
      if (!installed.length) throw new Error(`E_NOT_INSTALLED: persona ${id}`);
      const target = resolved ?? installed[installed.length - 1];
      persona.render(id, { version: target, check: true });
      const r = active.use(id, target, { reason: flag(args, "--reason") });
      out(asJson ? JSON.stringify(r) : `${id}: ${r.previous ?? "(未设置)"} → ${r.current.version}（${r.current.commit ?? "?"}, by ${r.current.by}）`);
      // 切换版本后宿主产物（agent md / skill 软链 / dsh profile）仍指向旧槽位 → 顺手重渲染，避免 verify 立刻报漂移
      try {
        const rd = persona.render(id);
        if (rd.drift.length) out(`  ↳ 已重渲染 ${rd.drift.length} 个宿主产物`);
      } catch (e: any) {
        const m = e?.message || String(e);
        if (m.startsWith("E_MANIFEST")) throw e;
        err(`warn: 宿主产物未重渲染（${m}）；可稍后运行 dia persona render ${id}`);
      }
      await autoIndexPersona(id);
      return 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      return m.startsWith("E_VERSION") ? 21 : 31;
    }
  }
  if (sub === "gc") {
    const id = positional(args)[0];
    if (!id) { err("usage: dia persona gc <id> [--keep N] [--dry-run] [--json]"); return 2; }
    try {
      const r = persona.gc(id, { keep: Number(flag(args, "--keep") || 3), dryRun: has(args, "--dry-run") });
      out(asJson ? JSON.stringify(r)
        : `kept: ${r.kept.join(", ") || "-"}\nremoved: ${r.removed.join(", ") || "-"}${has(args, "--dry-run") ? "（dry-run，未删除）" : ""}`);
      return 0;
    } catch (e: any) {
      err(e?.message || String(e));
      return String(e?.message || "").startsWith("E_NOT_INSTALLED") ? 20 : 31;
    }
  }
  if (sub === "show") {
    const id = positional(args)[0];
    if (!id) { err("missing id"); return 2; }
    const eff = active.effective(id);
    const hist = active.history(id, 5);
    if (asJson) { out(JSON.stringify({ id, effective: eff, history: hist }, null, 1)); return 0; }
    out(`${id}: 生效 ${eff ? `${eff.version}（${eff.source === "active" ? "active 指针" : "最新安装"}）` : "(未安装)"}`);
    for (const h of hist) out(`  ${h.at}  ${h.previous ?? "-"} → ${h.version}  by ${h.by}${h.reason ? `  ${h.reason}` : ""}`);
    return 0;
  }
  // 生效版本目录：服务入口 / 脚本取代码用（2026-10-30 迁移：dws-hub 服务入口从 yan-ref 切到这里）
  // 语义：id 缺省 ⇒ 走 persona 作用域（--persona / DIA_PERSONA / 唯一已装）；版本缺省 ⇒ active 指针
  if (sub === "path") {
    const spec = positional(args)[0] || "";
    const [wantId, wantVer] = spec.split("@");
    try {
      const sc = scope.current(wantId || undefined);
      if (!sc) { err("E_SCOPE: 未安装任何 persona（先 dia persona add <id>）"); return 31; }
      const hit = persona.dirOf(sc.id, wantVer || undefined);
      if (!hit) { err(`E_VERSION: ${sc.id}@${wantVer} 未安装`); return 21; }
      const eff = active.effective(sc.id);
      const payload = {
        id: sc.id,
        version: hit.version,
        dir: hit.dir,
        source: wantVer ? "explicit" : (eff?.source ?? "latest"),
        commit: active.read(sc.id)?.commit ?? null,
      };
      out(asJson ? JSON.stringify(payload, null, 1) : hit.dir);
      return 0;
    } catch (e: any) { err(e?.message || String(e)); return 31; }
  }
  if (sub === "check") {
    const id = positional(args)[0];
    if (!id) { err("missing id"); return 2; }
    try {
      const r = persona.checkUpstream(id, flag(args, "--version"));
      if (asJson) out(JSON.stringify(r, null, 1));
      else {
        out(`${r.id}@${r.version}  本地 ${String(r.local_commit).slice(0, 8)}  上游 ${r.upstream_commit ? String(r.upstream_commit).slice(0, 8) : "(未知)"}  → ${r.relation}`);
        out(`  内容校验：${r.verify_ok ? "ok" : "MISMATCH"}`);
        out(`  来源：${r.source ?? "(本地目录)"}${r.ref ? ` @ ${r.ref}` : ""}`);
      }
      // 0 一致；1 有更新；2 内容被改；3 无法判定
      if (!r.verify_ok) return 2;
      if (r.relation === "same" || r.relation === "local-only") return 0;
      if (r.relation === "differs") return 1;
      return 3;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      return 31;
    }
  }
  if (sub === "update") {
    const allowed = ["--ref", "--force", "--dry-run", "--rehome", "--json"];
    warnUnknownFlags(args, allowed);
    const bools = new Set(["--force", "--dry-run", "--rehome", "--json"]);
    const id = positional(args, bools)[0];
    if (!id) { err("missing id"); return 2; }
    const dryRun = has(args, "--dry-run");
    try {
      const r = persona.update(id, { ref: flag(args, "--ref"), force: has(args, "--force"), dryRun, rehome: has(args, "--rehome") });
      if (asJson) out(JSON.stringify(r));
      else if (dryRun) {
        out(`[dry-run] would update ${id} → ${r.installed.version}（原 ${r.previous ?? "-"}；未写盘、未切 active、未建索引）` +
          (r.installed.overwrites?.length ? `\n  ⚠ 将覆盖 ${r.installed.overwrites.length} 个产物：${r.installed.overwrites.join(", ")}` : "") +
          (r.installed.retired?.length ? `\n  ↳ 将清理旧 HOME 产物：${r.installed.retired.join(", ")}` : ""));
      } else {
        out(`updated ${id} → ${r.installed.version}（${String(r.installed.commit || r.installed.hash || "?").slice(0, 8)}, 原 ${r.previous ?? "-"}）` +
          (r.installed.retired?.length ? `\n  ↳ 已备份并清理旧 HOME 产物：${r.installed.retired.join(", ")}` : ""));
      }
      if (!asJson) {
        for (const w of persona.retireKeptWarnings(r.installed.retiredKeptDetail ?? (r.installed.retiredKept ?? []).map((p: string) => ({ path: p, kept: "user-edited" })))) out(`  ⚠ ${w}`);
        if (r.installed.access?.declared) out(accessLine(r.installed.access, Boolean(dryRun)));
        for (const w of r.installed.access?.warnings ?? []) out(`  ⚠ ${w}`);
      }
      // dry-run 不得写知识索引（autoIndexPersona 会真建索引）
      if (!dryRun) await autoIndexPersona(id);
      return 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_CONFLICT") || m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      return m.startsWith("E_SOURCE") ? 34 : 31;
    }
  }
  if (sub === "default") {
    const id = positional(args)[0] || null;
    try {
      if (has(args, "--show") || (!id && !has(args, "--unset"))) {
        const r = persona.showDefaultAgent({ host: flag(args, "--host") });
        out(asJson ? JSON.stringify(r) : `${r.current ?? "(未设置)"}  <- ${r.file}`);
        return 0;
      }
      const r = persona.setDefaultAgent(has(args, "--unset") ? null : id, { host: flag(args, "--host") });
      out(asJson ? JSON.stringify(r) : `${has(args, "--unset") ? "unset" : `default_agent = ${r.current}`}（原 ${r.previous ?? "未设置"}；备份 ${r.backup}）`);
      return 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_CONFIG")) return 21;
      if (m.startsWith("E_HOST")) return 33;
      return 31;
    }
  }
  if (sub === "create") {
    const id = positional(args)[0];
    if (!id) { err("usage: dia persona create <id> --dir DIR [--host opencode|dsh|codex] [--no-msg] [--dry-run] [--json]"); return 2; }
    try {
      const host = flag(args, "--host");
      const r = persona.create(id, { dir: flag(args, "--dir"), hosts: host ? [host] : undefined, dryRun: has(args, "--dry-run"), msg: !has(args, "--no-msg") });
      out(asJson ? JSON.stringify(r) : `${r.dryRun ? "[dry-run] " : ""}created ${r.id} -> ${r.dir}\n  ${r.files.join("\n  ")}`);
      return 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_USAGE")) return 2;
      if (m.startsWith("E_CONFLICT") || m.startsWith("E_MANIFEST")) return 32;
      if (m.startsWith("E_HOST")) return 33;
      return 31;
    }
  }
  if (sub === "render") {
    const id = positional(args)[0];
    if (!id) { err("usage: dia persona render <id> [--host opencode|dsh|codex] [--home DIR] [--rehome] [--check] [--json]"); return 2; }
    try {
      const r = persona.render(id, { host: flag(args, "--host"), home: flag(args, "--home"), check: has(args, "--check"), rehome: has(args, "--rehome") });
      if (asJson) out(JSON.stringify(r, null, 1));
      else if (r.check) out(r.drift.length ? `drift ${r.drift.length}:\n  ${r.drift.map((d: any) => `${d.action}: ${d.path}`).join("\n  ")}` : "ok（无 drift）");
      else out(`rendered ${r.id}@${r.version}${r.drift.length ? `（修复 ${r.drift.length} 处，备份 ${r.backups.length}）` : "（无变化）"}` +
        (r.retired?.length ? `\n  ↳ 已备份并清理旧 HOME 产物：${r.retired.join(", ")}` : "") +
        (r.retiredKept?.length ? `\n` + persona.retireKeptWarnings(r.retiredKeptDetail ?? r.retiredKept.map((p: string) => ({ path: p, kept: "user-edited" }))).map((w: string) => `  ⚠ ${w}`).join("\n") : "") +
        (r.msgKit && !r.msgKit.ok ? `\n  ⚠ dia-msg 未启用：${r.msgKit.reason}` : ""));
      if (!asJson) for (const w of r.access?.warnings ?? []) out(`  ⚠ ${w}`);
      if (!asJson && r.access?.declared) out(accessLine(r.access, Boolean(r.check)));
      return r.check && r.drift.length ? 1 : 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_USAGE")) return 2;
      if (m.startsWith("E_NOT_INSTALLED")) return 21;
      if (m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      if (m.startsWith("E_HOST")) return 33;
      return 31;
    }
  }
  if (sub === "remove") {
    // 参数校验必须早于安装态检查：未安装的 id + 未知参数也要报 E_USAGE，而不是 E_NOT_INSTALLED
    const usageErr = removeArgError(args);
    if (usageErr) { err(usageErr); return 2; }
    const id = removeId(args);
    if (!id) { err("missing id"); return 2; }
    try {
      const r = persona.remove(id, { version: flag(args, "--version") });
      const label = r.version ? `${id}@${r.version}` : id;
      out(asJson ? JSON.stringify(r) : `removed ${label}${r.removed.length ? " (" + r.removed.join(", ") + ")" : ""}` +
        (r.skipped?.length ? `\nskipped (hash/allowlist mismatch): ${r.skipped.join(", ")}` : ""));
      // 指定版本时「删掉请求的槽位」即成功；skipped 只表示共享/手改产物被保留。
      // 全量 remove 仍沿用旧语义：有 skipped 视为部分完成（30）。
      return r.skipped?.length && !r.version ? 30 : 0;
    } catch (e: any) {
      const m = e?.message || String(e);
      err(m);
      if (m.startsWith("E_VERSION")) return 21;
      if (m.startsWith("E_NOT_INSTALLED")) return 20;
      if (m.startsWith("E_MANIFEST") || m.startsWith("E_LOCKED")) return 32;
      return 31;
    }
  }
  err("usage: dia persona add|create|render|list|verify|remove|show|use|path|check|update|default");
  return 2;
}

async function kitCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  try {
    if (sub === "gc") {
      const keep = Number(flag(args, "--keep") || 1);
      const dry = has(args, "--dry-run");
      const r = kit.gc({ keep, dryRun: dry });
      if (asJson) out(JSON.stringify({ ...r, dry_run: dry }));
      else {
        out(`${dry ? "[dry-run] " : ""}removed ${r.removed.length} · kept ${r.kept.length}`);
        for (const x of r.removed) out(`  - ${x.id}@${x.version}`);
      }
      return 0;
    }
    if (sub === "add") {
      const from = flag(args, "--from") || positional(args)[0];
      if (!from) { err("missing --from"); return 2; }
      const r = kit.install(from, { ref: flag(args, "--ref"), dryRun: has(args, "--dry-run"), force: has(args, "--force") });
      out(asJson ? JSON.stringify(r)
        : `installed kit ${r.id}@${r.version} -> ${r.dir}${r.rendered.length ? `\n  ${r.rendered.map((e: any) => `${e.type}: ${e.path}`).join("\n  ")}` : ""}`);
      return 0;
    }
    if (sub === "list") {
      const rows = kit.list();
      out(asJson ? JSON.stringify(rows, null, 1) : rows.map((r: any) => `${r.id}: ${r.versions.join(", ")}${r.tags?.length ? ` [${r.tags.join(", ")}]` : ""}`).join("\n") || "(none)");
      return 0;
    }
    if (sub === "verify") {
      const id = positional(args)[0];
      if (!id) { err("missing id"); return 2; }
      const r = kit.verify(id, flag(args, "--version"));
      out(asJson ? JSON.stringify(r) : `${r.ok ? "ok" : "MISMATCH"} ${id}@${r.version}` +
        (r.drift.length ? `\n  drift: ${r.drift.join(", ")}` : ""));
      return r.ok ? 0 : 1;
    }
    if (sub === "remove") {
      const id = positional(args)[0];
      if (!id) { err("missing id"); return 2; }
      const r = kit.remove(id);
      out(asJson ? JSON.stringify(r) : `removed kit ${id}${r.removed.length ? " (" + r.removed.join(", ") + ")" : ""}` +
        (r.skipped.length ? `\nskipped (modified/not managed): ${r.skipped.join(", ")}` : ""));
      return r.skipped.length ? 30 : 0;
    }
  } catch (e: any) {
    err(e?.message || String(e));
    const m = e?.message || "";
    if (m.startsWith("E_CONFLICT") || m.startsWith("E_MANIFEST")) return 32;
    if (m.startsWith("E_SOURCE")) return 34;
    return 31;
  }
  err("usage: dia kit add|list|verify|remove");
  return 2;
}

/** `dia wt …` → packages/wt/bin/dia-wt（bash 实现，与 dia-job 同模式）。 */
function wtCli(argv: string[]): number {
  const home = resolvePath(paths.installDir(), "packages/wt/bin/dia-wt");
  const candidates = [
    process.env.DIA_WT_BIN,
    home,
    resolvePath(fileURLToPath(new URL("../", import.meta.url)), "packages/wt/bin/dia-wt"),
  ].filter(Boolean) as string[];
  const bin = candidates.find((c) => existsSync(c));
  if (!bin) { err("E_WT: dia-wt 未安装（npm 包不完整？`npm i -g @minonl/dia@latest` 重装；或设 DIA_WT_BIN）"); return 33; }
  const r = spawnSync("bash", [bin, ...argv], { stdio: "inherit", env: process.env });
  return r.status ?? 1;
}

/** `dia service add|remove|list|show|verify|health`（设计见 docs/service-noun.md §5）。 */
async function serviceCli(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  const asJson = has(args, "--json");
  const pos = positional(args);
  try {
    if (sub === "add") {
      const from = flag(args, "--from") || pos[0];
      const dir = flag(args, "--dir") || (from ? service.serviceDir((() => {
        try { return service.readServiceManifest(from).id; } catch { return basename(from); }
      })()) : undefined);
      if (!dir) { err("usage: dia service add (<--from SRC> | --dir DIR) [--ref REF] [--dry-run] [--json]"); return 2; }
      const r = service.add({ dir, from, ref: flag(args, "--ref"), dryRun: has(args, "--dry-run") });
      if (asJson) out(JSON.stringify(r, null, 1));
      else {
        out(`${r.dryRun ? "would install" : "installed"} service ${r.id}@${r.version} -> ${r.dir}`);
        out(`  gen: ${r.gen}`);
        out(`  entry: ${r.entry.path}${r.entry.link ? ` （稳定入口 ${r.entry.link}）` : ""}`);
        out(`  jobs: ${[r.jobs.service, r.jobs.health].filter(Boolean).join(", ")}（backend: ${r.backend}）`);
        if (r.target_mismatch) out(`  ! lifecycle.target 不是本机：按归属声明应在别的机器上运行（dia 只提示）`);
        if (r.backend === "systemd") out(`  · 常驻服务需 loginctl enable-linger ${process.env.USER || "$USER"}（否则注销后停止）`);
      }
      return 0;
    }
    if (sub === "remove") {
      const id = pos[0];
      if (!id) { err("usage: dia service remove <id>"); return 2; }
      const r = service.remove({ id });
      out(asJson ? JSON.stringify(r, null, 1) : `removed service ${id}` +
        (r.removed.length ? `\n  ${r.removed.join("\n  ")}` : "") + (r.skipped.length ? `\n  skipped: ${r.skipped.join(", ")}` : ""));
      return 0;
    }
    if (sub === "list" || sub === undefined) {
      const rows = service.listServices();
      if (asJson) { out(JSON.stringify(rows, null, 1)); return 0; }
      if (!rows.length) { out("(no services)"); return 0; }
      for (const r of rows) {
        out(`${r.id}@${r.version ?? "-"}  health=${r.label}${r.problem ? `  ! ${r.problem}` : ""}`);
        if (r.lifecycle) out(`  lifecycle: ${r.lifecycle.type}${r.lifecycle.interval ? ` ${r.lifecycle.interval}s` : ""}${r.target ? ` target=${r.target}${r.on_this_host ? "" : "（非本机）"}` : ""}`);
      }
      return 0;
    }
    if (sub === "show") {
      const id = pos[0];
      if (!id) { err("usage: dia service show <id>"); return 2; }
      const r = service.showService(id);
      if (!r) { err(`E_NOT_INSTALLED: service ${id}`); return 2; }
      if (asJson) { out(JSON.stringify(r, null, 1)); return 0; }
      out(`${r.id}@${r.version ?? "-"}  dir=${r.dir}`);
      out(`  health: ${r.label}${r.last_error ? `  (last_error: ${r.last_error})` : ""}`);
      out(`  gen: ${r.gen ?? "-"}  adopted: ${r.adopted}`);
      if (r.lock) out(`  entry: ${r.lock.entry.path}${r.lock.entry.link ? ` （稳定入口 ${r.lock.entry.link}）` : ""}`);
      out(`  jobs: ${[r.jobs.service, r.jobs.health].filter(Boolean).join(", ")}`);
      if (r.last) out(`  last: ts=${r.last.ts} state=${r.last.state} candidate=${r.last.candidate}/${r.last.streak} source=${r.last.source}`);
      if (r.problem) out(`  ! ${r.problem}`);
      return 0;
    }
    if (sub === "verify") {
      const id = pos[0];
      const dir = flag(args, "--dir") || (id ? service.serviceDir(id) : undefined);
      if (!dir) { err("usage: dia service verify <id|--dir DIR>"); return 2; }
      const r = service.verify(dir);
      out(asJson ? JSON.stringify(r, null, 1) : `${r.ok ? "ok" : "DRIFT"} ${r.id}（entry: ${r.entry.kind} ${r.entry.path}）` +
        (r.drift.length ? `\n  ${r.drift.map((d) => `${d.code}: ${d.detail}`).join("\n  ")}` : ""));
      return r.ok ? 0 : 1;
    }
    if (sub === "health") {
      // --exit N 是 flag（不是位置参数）：目标 id 取剩余位置参数的第一个
      const id = (() => {
        const f = new Set(["--exit", "--gen", "--state-file", "--json"]);
        for (let i = 0; i < args.length; i++) {
          if (args[i].startsWith("--")) { if (!args[i].includes("=") && f.has(args[i])) i++; continue; }
          return args[i];
        }
        return undefined;
      })();
      if (!id) { err("usage: dia service health <id>"); return 2; }
      const fromWrapper = has(args, "--from-wrapper");
      const ex = flag(args, "--exit");
      // agent 型（§14.3）：健康由 dia 自己发起 ACP initialize + session/new，没有外部 cmd 可跑
      const dir = service.serviceDir(id);
      const svc = service.readServiceManifest(dir);
      if (service.healthcheckKind(svc.healthcheck) === "acp" && !fromWrapper) {
        const run = await service.runAcpHealth(svc, { dir });
        const rec = service.recordHealth(svc, run.judgement, { gen: flag(args, "--gen"), stateFile: flag(args, "--state-file") });
        const code = run.judgement.state === "ok" ? 0 : run.judgement.state === "degraded" ? 30 : 1;
        if (asJson) out(JSON.stringify({ id, verdict: run.judgement.state, shown: rec.record.state, exit: run.judgement.exit, detail: run.judgement.detail, steps: run.steps }, null, 1));
        else out(`${id}: ${run.judgement.state}（shown=${rec.record.state}${run.judgement.detail ? ", " + run.judgement.detail : ""}）`);
        return code;
      }
      const r = service.runServiceHealth(id, {
        wrapperExit: fromWrapper ? Number(ex ?? "1") : undefined,
        gen: flag(args, "--gen"),
        stateFile: flag(args, "--state-file"),
      });
      if (asJson) out(JSON.stringify(r.json, null, 1));
      else out(`${r.id}: ${r.json.verdict}（shown=${r.record.state}${r.judgement.timeout ? ", timeout" : ""}${r.judgement.detail ? ", " + r.judgement.detail : ""}）`);
      return r.exit;
    }
  } catch (e: any) {
    const m = e?.message || String(e);
    err(m);
    if (e?.code === "E_USAGE") return 2;
    if (m.startsWith("E_UNSTABLE_ENTRY") || m.startsWith("E_MANIFEST") || m.startsWith("E_NO_MANIFEST")) return 32;
    if (m.startsWith("E_BACKEND")) return 33;
    if (m.startsWith("E_NOT_INSTALLED")) return 30;
    return 31;
  }
  err("usage: dia service add|remove|list|show|verify|health");
  return 2;
}

async function resumeCli(argv: string[]): Promise<number> {
  const session = flag(argv, "--session");
  if (!session) { err("missing --session"); return 2; }
  try {
    const card = resumeCard(session);
    if (has(argv, "--json")) out(JSON.stringify(card, null, 1));
    else {
      out(`session ${card.session}: ${card.completed_runs} steps done`);
      out(`last: ${card.last_tool} ${card.last_run} exit=${card.last_exit}`);
      if (card.last_failure) out(`last failure: ${card.last_failure.tool} ${card.last_failure.run_id} exit=${card.last_failure.exit}`);
      out(`cwd: ${card.cwd}`);
      out(`audit: ${card.audit_ok ? "ok" : "gap=" + card.audit_gap}`);
      out(card.resume_hint);
    }
    return card.audit_ok ? 0 : 1;
  } catch (e: any) {
    err(e?.message || String(e));
    return 42;
  }
}

async function runCli(argv: string[]): Promise<number> {
  const sep = argv.indexOf("--");
  const flags = sep >= 0 ? argv.slice(0, sep) : argv;
  const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
  const session = flag(flags, "--session") || process.env.DIA_SESSION;
  if (!session) { err("missing --session (or DIA_SESSION)"); return 2; }
  if (!cmd.length) { err("usage: dia run --session S -- <cmd> [args...]"); return 2; }
  const r = runWrapped(cmd, {
    session,
    tool: flag(flags, "--tool"),
    agent: flag(flags, "--agent") || null,
    waive: has(flags, "--waive"),
    risk: flag(flags, "--risk") ? Number(flag(flags, "--risk")) : undefined,
    redline: has(flags, "--redline"),
    cwd: flag(flags, "--cwd"),
    json: has(flags, "--json"),
  });
  if (has(flags, "--json")) out(JSON.stringify(r));
  else if (r.frozen_before) err("refused: system is frozen (run `dia freeze status`)");
  return r.exit;
}

const BUILTIN_COMMANDS = new Set([
  "kb", "ingest", "audit", "freeze", "guard", "run", "resume", "persona", "doctor", "deps", "cache",
  "env", "kit", "service", "wt", "cmd", "collab", "whoami", "in", "out", "ack", "reply", "close", "show",
  "msg", "agents", "team", "job", "price", "version", "update", "postinstall", "migrate",
  "graph", "task", "wb", "beat", "claim", "claims", "unclaim", "guide", "capabilities",
]);

export async function main(rawArgv: string[]): Promise<number> {
  // 全局作用域参数：`dia --persona yan kb …` / `dia --persona=yan kb …`
  const argv = [...rawArgv];
  const pi = argv.indexOf("--persona");
  if (pi >= 0 && argv[pi + 1]) { process.env.DIA_PERSONA = argv[pi + 1]; argv.splice(pi, 2); }
  const peq = argv.find((a) => a.startsWith("--persona="));
  if (peq) { process.env.DIA_PERSONA = peq.slice("--persona=".length); argv.splice(argv.indexOf(peq), 1); }
  const [cmd] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") { help(); return 0; }
  // 内置命令永远优先；同名 persona 命令被遮蔽时给一行提示（否则会静默跑错，实测 `claims`）
  if (cmd && process.env.DIA_PERSONA && BUILTIN_COMMANDS.has(cmd)) {
    try {
      if (personaCommandNames().includes(cmd)) err(`! note: 内置命令 ${cmd} 优先；persona 的同名命令请用 \`dia cmd ${cmd}\``);
    } catch { /* scope 不可用时忽略 */ }
  }
  // ── 单一拦截点：任何子命令的 --help/-h 都在这里一次处理（issue #228；job/wt 走各自通路）──
  // 值位（`--body --help`）由白名单放行；拿不准时按「要帮助」处理，绝不执行。
  const gate = helpGate(cmd, argv.slice(1));
  if (gate !== null) return gate;
  if (cmd === "version" || cmd === "--version") { out(`dia ${cliVersion()}`); return 0; }
  // 入口优先：装完就能自解释（内容随 dist 分发，不读仓库路径）
  if (cmd === "guide") return guideCli(argv.slice(1), cliVersion());
  if (cmd === "capabilities") return capabilitiesCli(argv.slice(1), cliVersion());
  if (cmd === "update") {
    const check = has(argv, "--check");
    const cur = cliVersion();
    let latest = "", next = "";
    try {
      const raw = execFileSync("npm", ["view", "@minonl/dia", "dist-tags", "--json"], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] });
      const parsed = JSON.parse(raw || "{}");
      // npm view --json 对 dist-tags 返回数组（[{"latest":...}]），对象形态也兼容
      const tags = Array.isArray(parsed) ? (parsed[0] || {}) : parsed;
      latest = String(tags.latest || ""); next = String(tags.next || "");
    } catch (e: any) {
      err(`E_UPDATE: 查不到 registry 版本（${String(e?.message || e).split("\n")[0]}）`);
      return 1;
    }
    const cmp = (a: string, b: string) => {
      const pa = a.split(/[.-]/).slice(0, 3).map(Number), pb = b.split(/[.-]/).slice(0, 3).map(Number);
      for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      return 0;
    };
    const ahead = latest && cmp(cur, latest) > 0;
    const install = paths.installDir();
    const npmManaged = install.split(/[\\/]/).includes("node_modules") && install.includes("@minonl");
    out(`当前 ${cur}｜latest ${latest || "-"}｜next ${next || "-"}${ahead ? "（当前领先 latest）" : ""}`);
    out(`安装目录 ${install}（${npmManaged ? "npm 全局包" : "脚本安装"}）`);
    if (check) return latest && !ahead && latest !== cur ? 1 : 0;
    if (latest && (latest === cur || ahead)) { out(ahead ? "当前版本领先 latest（预发布）" : "已是最新"); return 0; }
    if (!npmManaged) {
      // 脚本安装（install.sh）→ npm 装到全局 prefix 可能不在 PATH 上，别做无效升级
      let source = "";
      try { source = String(JSON.parse(readFileSync(join(install, "install.json"), "utf8")).source || ""); } catch {}
      out(`当前是脚本安装（${install}）。推荐切到 npm 全局安装，之后升级都走 npm：`);
      out(`  npm i -g @minonl/dia@latest`);
      out(`  ln -sfn "$(npm prefix -g)/bin/dia" ~/.local/bin/dia   # 让稳定路径指向 npm 安装`);
      out(`（仍要脚本安装：cd ${source || "<dia 仓库>"} && git pull && bun run build && bash install.sh —— 已降级为开发/离线通道）`);
      return 0;
    }
    // npm 12 起默认拦截全局包的安装脚本 → 带上 allow-scripts；老 npm 不认这个 flag 时退回普通安装
    let r = spawnSync("npm", ["i", "-g", "@minonl/dia@latest", "--allow-scripts=@minonl/dia"], { stdio: "inherit" });
    if (r.status !== 0) {
      r = spawnSync("npm", ["i", "-g", "@minonl/dia@latest"], { stdio: "inherit" });
      if (r.status !== 0) { err("E_UPDATE: npm 安装失败（可能需要 sudo 或调整 npm prefix）"); return r.status || 1; }
    }
    out(`已更新到 ${latest}（已生效；新终端/会话直接使用）`);
    // npm 11 起默认屏蔽安装脚本（allowScripts）→ 升级后在本进程内补一次自举，保证「装完即用」
    try {
      const b = defaultMsg.ensure(undefined, { force: true });
      out(b.ok ? `内置能力已同步（${b.kit}）` : `! 内置能力未装配：${b.reason}（修复：dia postinstall）`);
      const jr = refreshJobCopy();
      if (jr?.updated) out(`dia-job 副本已刷新（${jr.path}）`);
    } catch { /* 自举失败不影响升级结果 */ }
    // 渲染迁移必须由**新装的那份** CLI 执行：当前进程仍是升级前的代码，
    // dia 新版本可能改了「期望字节」（如 agent md 追加能力索引块），用旧代码重渲染等于没迁移。
    // npm 12 默认拦安装脚本 → 这里显式补跑一次（幂等、写前备份、失败只告警）。
    try {
      const bin = join(paths.installDir(), "bin", "dia.js");
      if (existsSync(bin)) {
        const r2 = spawnSync(process.execPath, [bin, "postinstall", "--quiet"], { stdio: "inherit", timeout: 120_000 });
        if (r2.status !== 0) out("! 渲染迁移未完成（新 CLI 的 postinstall 非 0）；可手动跑 dia postinstall");
      }
    } catch (e: any) {
      out(`! 渲染迁移跳过（${e?.message || e}）；可手动跑 dia postinstall`);
    }
    // 升级只换 CLI；已 adopt 仓的钩子是生成副本，模板版本不一致时提醒（不自动改别的仓）
    try {
      const commonRaw = execFileSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const common = resolvePath(commonRaw);
      if (existsSync(join(common, "dia", "config.json"))) {
        const wtbin = join(paths.installDir(), "packages/wt/bin/dia-wt");
        const want = existsSync(wtbin)
          ? (readFileSync(wtbin, "utf8").match(/^DIA_WT_GUARD_VERSION=(\d+)/m)?.[1] ?? "")
          : "";
        const hook = join(common, "dia", "hooks", "pre-push");
        const have = existsSync(hook)
          ? (readFileSync(hook, "utf8").match(/^# dia-wt guard-version: (\d+)/m)?.[1] ?? "")
          : "";
        if (want && have !== want) {
          out(`提示：当前仓钩子模板过期（${have || "无标记"} != ${want}）；运行 dia wt adopt . --apply 刷新`);
        }
      }
    } catch { /* 非 git 仓 / 无权限：不影响升级结果 */ }
    return 0;
  }
  if (cmd === "kb") {
    try { return await kb(argv.slice(1)); }
    catch (e: any) {
      if (String(e?.code || "").startsWith("E_INDEX_")) { err(e.message); return 3; }
      throw e;
    }
  }
  if (cmd === "ingest") return ingestCli(argv.slice(1));
  if (cmd === "audit") return auditCli(argv.slice(1));
  if (cmd === "freeze") return freezeCli(argv.slice(1));
  if (cmd === "guard") return guardCli(argv.slice(1));
  if (cmd === "run") return runCli(argv.slice(1));
  if (cmd === "resume") return resumeCli(argv.slice(1));
  if (cmd === "persona") return personaCli(argv.slice(1));
  if (cmd === "kit") return kitCli(argv.slice(1));
  if (cmd === "service") return serviceCli(argv.slice(1));
  if (cmd === "wt") return wtCli(argv.slice(1));
  if (cmd === "env") {
    const [sub, ...rest] = argv.slice(1);
    const sc = safeScope(flag(rest, "--persona"));
    const personaEnv = sc?.env ? { files: sc.env.files, keys: sc.env.keys } : undefined;
    const filesArg = flag(rest, "--files");
    const keysArg = flag(rest, "--keys");
    const cfg = envx.resolveConfig({
      persona: personaEnv,
      files: filesArg ? filesArg.split(":") : undefined,
      keys: keysArg ? keysArg.split(",") : undefined,
    });
    try {
      if (sub === "bw") {
        const [act = "status", ...rest2] = rest;
        try {
          if (act === "status") {
            const s = bw.status();
            if (has(rest2, "--json")) out(JSON.stringify(s));
            else out(`${s.status}${s.detail ? "（" + s.detail + "）" : ""}`);
            return s.status === "unlocked" ? 0 : 1;
          }
          if (act === "unlock") {
            const r = bw.unlock({ passwordFile: flag(rest2, "--passwordfile") });
            if (!r.ok) { err(r.error); return 1; }
            out("unlocked（session 已落盘 0600，不显示）");
            return 0;
          }
          if (act === "lock") {
            const r = bw.lock();
            if (!r.ok) { err("E_BW: " + r.error); return 1; }
            out("locked");
            return 0;
          }
          if (act === "run") {
            const maps = bw.parseMaps(flags(rest2, "--map"));
            if (!maps.length) { err("usage: dia env bw run --map KEY=item [--map …] [--task T] -- <cmd…>"); return 2; }
            const sep = rest2.indexOf("--");
            if (sep < 0 || sep === rest2.length - 1) { err("missing -- <cmd…>"); return 2; }
            const [command, ...cmdArgs] = rest2.slice(sep + 1);
            const extra = await bw.resolveMaps(maps, flag(rest2, "--task"));
            const r = bw.runWithEnv(extra, command, cmdArgs);
            process.stdout.write(r.out);
            process.stderr.write(r.err);
            return r.code;
          }
          if (act === "serve") {
            const pw = flag(rest2, "--passwordfile");
            if (pw) {
              const u = bw.unlock({ passwordFile: pw });
              if (!u.ok) { err(u.error); return 1; }
            }
            const h = await bw.serve({ socket: flag(rest2, "--socket"), ready: () => out(`broker listening ${bw.socketFile()}`) });
            process.on("SIGINT", () => { h.close(); process.exit(0); });
            process.on("SIGTERM", () => { h.close(); process.exit(0); });
            await new Promise(() => { /* keep alive; server holds the loop */ });
            return 0;
          }
          if (act === "get") {
            const item = flag(rest2, "--item");
            if (!item) { err("usage: dia env bw get --item ITEM [--env KEY] [--task T]"); return 2; }
            const viaBroker = await bw.askBroker({ env: flag(rest2, "--env"), item, task: flag(rest2, "--task") }).catch(() => null);
            const value = viaBroker ?? bw.getItemPassword(item);
            if (has(rest2, "--json")) out(JSON.stringify({ item, ok: true }));
            else out(value); // 仅调用方管道消费；日志/截图不要捕获
            return 0;
          }
          err("usage: dia env bw status|unlock|lock|run");
          return 2;
        } catch (e: any) { err(e?.message || String(e)); return 1; }
      }
      if (sub === "list" || (!sub && has(rest, "--list"))) {
        const r = envx.list(cfg);
        if (has(rest, "--json")) { out(JSON.stringify(r, null, 1)); return r.keys.every((k) => k.found) ? 0 : 1; }
        for (const f of r.files) out(`${f.exists ? "✓" : "!"} ${f.path}${f.exists ? `（${f.keys} 个键）` : "（缺失）"}`);
        for (const k of r.keys) out(`  ${k.found ? "✅" : "❌"} ${k.key}${k.found ? "" : "（未找到）"}`);
        out("（不回显值）");
        return r.keys.every((k) => k.found) ? 0 : 1;
      }
      if (sub === "check") {
        const target = positional(rest);
        const r = envx.check(cfg, target.length ? target : cfg.keys);
        for (const k of r) out(`  ${k.found ? "✅" : "❌"} ${k.key}${k.found ? `（${k.length} 字符）` : "（未找到）"}`);
        return r.every((k) => k.found) ? 0 : 1;
      }
      // run：`dia env [--dry-run] [--redact] <cmd…>`，也接受 `dia env run …`
      const args = sub === "run" ? rest : [sub, ...rest].filter((x) => x !== undefined);
      const dry = has(args, "--dry-run");
      const redact = has(args, "--redact") || process.env.DIA_ENV_REDACT === "1";
      const bwMaps = bw.parseMaps(flags(args, "--bw"));
      // 去掉 dia 自己的 flag 与其值，剩下的才是要执行的命令
      const valueFlags = new Set(["--files", "--keys", "--bw", "--task", "--persona"]);
      const cleaned: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--dry-run" || a === "--redact" || a === "--") continue;
        if (valueFlags.has(a)) { i++; continue; }
        if (a.startsWith("--files=") || a.startsWith("--keys=") || a.startsWith("--bw=") || a.startsWith("--task=")) continue;
        cleaned.push(a);
      }
      if (!cleaned.length) { err("usage: dia env run [--dry-run] [--redact] [--bw KEY=item …] <cmd…>"); return 2; }
      const extraEnv = bwMaps.length ? await bw.resolveMaps(bwMaps, flag(args, "--task")) : undefined;
      const r = envx.run(cfg, cleaned, { dryRun: dry, redact, extraEnv });
      if (dry) {
        out(`将注入 ${r.injected.length} 个键到：${cleaned[0]}`);
        for (const k of r.injected) out(`  · ${k}（${envx.check(cfg, [k])[0]?.length ?? 0} 字符）`);
        if (r.missing.length) err(`未找到（不注入）：${r.missing.join(", ")}`);
        return 0;
      }
      if (r.missing.length) err(`未找到（不注入）：${r.missing.join(", ")}`);
      return r.exit;
    } catch (e: any) {
      err(e?.message || String(e));
      return String(e?.message || "").startsWith("E_CMD") ? 2 : 1;
    }
  }
  if (cmd === "doctor") {
    if (has(argv, "--paths")) {
      const roots = {
        install: paths.installDir(),
        data: paths.diaHome(), personas: paths.personasDir(), msg: paths.msgRoot(),
        agents: paths.agentsRoot(), state: paths.stateDir(), cache: paths.cacheRoot(), job: paths.jobRoot(),
      };
      out(has(argv, "--json") ? JSON.stringify(roots, null, 1) : Object.entries(roots).map(([k, v]) => `${k.padEnd(9)} ${v}`).join("\n"));
      return 0;
    }
    const r = await doctor.run({ persona: flag(argv, "--persona"), core: has(argv, "--core") });
    if (has(argv, "--json")) out(JSON.stringify(r, null, 1));
    else {
      for (const c of r.checks) out(`${c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "✗"} ${c.name.padEnd(20)} ${c.detail}`);
      out(`verdict: ${r.verdict}`);
    }
    return r.verdict === "ok" ? 0 : r.verdict === "warn" ? 1 : 2;
  }
  if (cmd === "deps") {
    const [sub = "list", ...rest] = argv.slice(1);
    const asJson = has(rest, "--json");
    const file = flag(rest, "--file");
    if (sub === "list") {
      const hosts = service.requiredHosts();
      const rows = deps.load(file).map((e: any) => ({ ...e, check: deps.check(e, { requiredHosts: hosts }) }));
      if (asJson) out(JSON.stringify(rows, null, 1));
      else if (!rows.length) out("（无登记）");
      else for (const r of rows) out(`${r.check.status === "ok" ? "✓" : r.check.status === "warn" ? "!" : "✗"} ${r.check.detail}`);
      return rows.some((r: any) => r.check.status === "fail") ? 2 : 0;
    }
    if (sub === "record") {
      const id = flag(rest, "--id"), kind = flag(rest, "--kind"), version = flag(rest, "--version");
      if (!id || !kind || !version) {
        err("usage: dia deps record --id <kind:name@ver> --kind <host_cli|npm|bundle|datastore|model> --version <ver> [--resolved R] [--role required|optional] [--result pass|fail|unknown] [--evidence P] [--integrity I] [--removal-after DATE] [--file PATH]");
        return 2;
      }
      const entry: deps.DepEntry = {
        id, kind, version,
        resolved: flag(rest, "--resolved"),
        integrity: flag(rest, "--integrity") || "unknown",
        role: flag(rest, "--role") || "optional",
        verified_at: new Date().toISOString().slice(0, 10),
        verified_by: process.env.USER || "cli",
        method: "manual",
        result: flag(rest, "--result") || "unknown",
        support: "active",
        removal_after: flag(rest, "--removal-after"),
        evidence: flag(rest, "--evidence"),
      } as deps.DepEntry;
      for (const k of Object.keys(entry) as (keyof deps.DepEntry)[]) if (entry[k] === undefined) delete (entry as any)[k];
      const path = deps.append(entry, file);
      out(asJson ? JSON.stringify(entry) : `recorded ${id} -> ${path}`);
      return 0;
    }
    err("usage: dia deps list|record");
    return 2;
  }
  if (cmd === "cache") {
    const [sub = "list", ...rest] = argv.slice(1);
    const asJson = has(rest, "--json");
    const root = flag(rest, "--root");
    if (sub === "list") {
      const rows = cache.list(root);
      if (asJson) out(JSON.stringify(rows, null, 1));
      else if (!rows.length) out("（缓存为空）");
      else {
        for (const r of rows) {
          const git = r.git ? `git:${r.git.head ?? "-"}${r.localOnly ? " ⚠本地独有" : ""}` : "非 git";
          const ref = r.referencedBy.length ? `引用 ${r.referencedBy.join(",")}` : "无引用";
          out(`${r.key.padEnd(24)} ${cache.human(r.bytes).padStart(7)}  ${git}  ${ref}`);
        }
      }
      return 0;
    }
    if (sub === "gc") {
      const r = cache.gc({ apply: has(rest, "--apply"), force: has(rest, "--force"), referenced: has(rest, "--referenced"), root: root ?? undefined });
      const apply = has(rest, "--apply");
      if (asJson) out(JSON.stringify({ ...r, entries: r.entries.length }, null, 1));
      else {
        for (const e of r.removed) out(`${apply ? "✓ 删除" : "· 待删"} ${e.key}  ${cache.human(e.bytes)}`);
        for (const s of r.skipped) out(`! 跳过 ${s.entry.key}  ${s.reason}`);
        out(`${apply ? "已删除" : "dry-run（加 --apply 执行）"}：${r.removed.length} 条，${cache.human(r.freedBytes)}${r.skipped.length ? `；跳过 ${r.skipped.length} 条` : ""}`);
        if (!apply && r.removed.length) out("提示：cache 是可再生的派生数据；需要长期保留的内容请先备份出 cache（如 git bundle）。");
      }
      return 0;
    }
    err("usage: dia cache list [--root NAME] [--json] | gc [--apply] [--force] [--referenced] [--json]");
    return 2;
  }
  // B：`dia cmd <name>` 只查 persona（外部）命令，允许与内置同名也不回退
  if (cmd === "cmd") {
    const [name, ...rest] = argv.slice(1);
    if (!name) {
      const names = personaCommandNames();
      err(names.length ? `usage: dia cmd <name> [args…]  可用：${names.join(" | ")}` : "usage: dia cmd <name> [args…]（当前 persona 未声明任何命令）");
      return 2;
    }
    const rc = delegatePersonaCommand(name, rest);
    if (rc === null) { err(`E_CMD: persona 未声明命令 ${name}`); return 34; }
    return rc;
  }
  if (cmd === "task") return taskCli(argv.slice(1));
  if (cmd === "wb") {
    const rest = argv.slice(1);
    if (rest.includes("--web")) {
      // `wb --web` = 复用 graph 的本机只读 web（track 节点/面板已在 graph 里）
      const fwd = ["--serve", ...rest.filter((a) => a !== "--web")];
      return graphCli(fwd);
    }
    return wbCli(rest);
  }
  if (cmd === "beat") return beatCli(argv.slice(1));
  if (cmd === "graph") return graphCli(argv.slice(1));
  if (cmd === "msg") return msgCli(argv.slice(1));
  if (cmd === "claim" || cmd === "claims" || cmd === "unclaim") return claimsCli(argv);
  if (cmd === "postinstall") {
    // npm/bun 全局安装后自动跑一次（见 scripts/postinstall.mjs）；也可手动补跑
    const quiet = has(argv.slice(1), "--quiet");
    try {
      const r = defaultMsg.ensure(undefined, { force: true });
      const jr = refreshJobCopy();
      if (!quiet) {
        out(r.ok ? `postinstall: kit=${r.kit}` : `postinstall: skipped（${r.reason}）`);
        if (jr?.updated) out(`postinstall: dia-job 副本已刷新（${jr.path}）`);
      }
    } catch (e: any) {
      if (!quiet) err(`postinstall: 跳过（${e?.message || e}）`);
    }
    // 默认协作行为自举：内置 clean-slice kit + opencode instructions 受管块；永不使 postinstall 失败。
    try {
      const cr = defaultCollab.ensure({ force: true });
      if (!quiet) {
        out(cr.ok
          ? `postinstall: collab kit=${cr.kit} instructions=${cr.instructions}${cr.reason ? `（${cr.reason}）` : ""}`
          : `postinstall: collab skipped（${cr.reason}）`);
      }
    } catch (e: any) {
      if (!quiet) err(`postinstall: collab skipped（${e?.message || e}）`);
    }
    // 升级迁移：dia 升级可能改变「期望字节」（如 agent md 末尾追加 dia 能力索引块）。
    // 不重渲染的话，用户装完第一次 `dia persona render <id> --check` / `verify` 就是红的；
    // 而 --check 的严格性要保留（不做兼容窗口放水）。渲染幂等、写前备份、失败只告警。
    try {
      const mig = persona.migrateRendered();
      const done = mig.filter((m) => m.action === "rendered");
      if (!quiet && done.length) out(`postinstall: 已重渲染 ${done.length} 个 persona（升级迁移）：${done.map((m) => m.id).join(", ")}`);
      // 备份目录必须打印：升级迁移会自动覆盖宿主产物，用户唯一能回滚的就是这里（验证位提的）。
      // `--quiet`（npm 安装时）仍然闭嘴：那里只允许机器可判的安静输出。
      if (!quiet) for (const m of done) for (const b of m.backups ?? []) out(`postinstall: ${m.id} 覆盖前备份 → ${b}`);
      for (const m of mig) if (m.action === "error" && !quiet) err(`postinstall: ${m.id} 重渲染跳过（${m.error}）`);
    } catch (e: any) {
      if (!quiet) err(`postinstall: 渲染迁移跳过（${e?.message || e}）`);
    }
    return 0; // 绝不因为自举失败让 npm install 失败
  }
  if (cmd === "migrate") return migrateCli(argv.slice(1));
  if (cmd === "collab") return collabCli(argv.slice(1));
  if (["whoami", "in", "out", "ack", "reply", "close", "show"].includes(cmd)) return collabCli(argv);
  if (cmd === "agents") return agentsCli(argv.slice(1));
  if (cmd === "team") return teamCli(argv.slice(1));
  if (cmd === "job") {
    const rest = argv.slice(1);
    // 事故根因（issue #228）：`dia job uninstall --help` 曾把 --help 原样透传给 yan-task ⇒ 真执行。
    // 这里在 spawn 之前判定：值位（--desc --help）不算，其余一律只打印用法。
    if (helpRequested(rest)) {
      const sub = rest.find((a) => a && !a.startsWith("-"));
      if (sub && renderHelp(`job ${sub}`)) return 0;
      if (renderHelp("job")) return 0;
    }
    if (rest[0] === "migrate") return jobMigrate(rest.slice(1));
    // `dia job status|list`：追一列 health（只读缓存，不执行检查；见 docs/service-noun.md §6）
    if (rest[0] === "status" || rest[0] === "list") {
      const r = runJobCapture(rest);
      if (r.stderr) process.stderr.write(r.stderr);
      const text = service.decorateStatus(r.stdout, (id) => service.readServiceHealth(id));
      if (text) out(text.replace(/\n$/, ""));
      return r.status;
    }
    return runJob(rest);
  }
  if (cmd === "price") {
    const table = loadPrices();
    if (has(argv.slice(1), "--json")) out(JSON.stringify(table, null, 1));
    else for (const [m, p] of Object.entries(table)) out(`${m}	${p ? `$${p.input}/$${p.output} per Mtok` : "unpriced"}`);
    return 0;
  }
  // A：内置命令未命中 → 查 persona 声明的一级命令（内置永远优先，不能被覆盖）
  {
    const rc = delegatePersonaCommand(cmd, argv.slice(1));
    if (rc !== null) return rc;
  }
  err(`unknown command: ${cmd}`);
  help();
  return 2;
}

/** 退出前让 stdout/stderr 自然排空：管道（| node / jq）下直接 process.exit 会截断未写出的数据
 *  （2026-11-18 实测：`dia graph --json | node` 在 54KB 处被切，重定向到文件正常）。
 *  做法：只设 exitCode，让 Node 在事件循环空时退出；1s 兜底强制退出（unref，不阻止正常退出）。 */
function exitAfterFlush(code: number): void {
  process.exitCode = code;
  const t = setTimeout(() => process.exit(code), 1000);
  t.unref();
}

main(process.argv.slice(2)).then(exitAfterFlush).catch((e) => {
  process.stderr.write((e?.message || String(e)) + "\n");
  exitAfterFlush(1);
});
