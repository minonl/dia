#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseOutputMeta, redact, runOpencodeHelp, seededShuffle } from "./eval-lib.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(SCRIPT_DIR, "pilot.config.json");

type Json = any;

interface CliArgs {
  config: string;
  runsDir: string | null;
  out: string | null;
  mapping: string | null;
  results: string | null;
  judge: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    config: DEFAULT_CONFIG,
    runsDir: null,
    out: null,
    mapping: null,
    results: null,
    judge: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--judge") args.judge = true;
    else if (a === "--config") {
      const next = argv[++i];
      if (!next) throw new Error("--config 需要一个路径");
      args.config = resolve(next);
    } else if (a.startsWith("--config=")) {
      args.config = resolve(a.slice("--config=".length));
    } else if (a === "--runs-dir") {
      const next = argv[++i];
      if (!next) throw new Error("--runs-dir 需要一个路径");
      args.runsDir = resolve(next);
    } else if (a.startsWith("--runs-dir=")) {
      args.runsDir = resolve(a.slice("--runs-dir=".length));
    } else if (a === "--out") {
      const next = argv[++i];
      if (!next) throw new Error("--out 需要一个路径");
      args.out = resolve(next);
    } else if (a.startsWith("--out=")) {
      args.out = resolve(a.slice("--out=".length));
    } else if (a === "--mapping") {
      const next = argv[++i];
      if (!next) throw new Error("--mapping 需要一个路径");
      args.mapping = resolve(next);
    } else if (a.startsWith("--mapping=")) {
      args.mapping = resolve(a.slice("--mapping=".length));
    } else if (a === "--results") {
      const next = argv[++i];
      if (!next) throw new Error("--results 需要一个路径");
      args.results = resolve(next);
    } else if (a.startsWith("--results=")) {
      args.results = resolve(a.slice("--results=".length));
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return args;
}

function resolveFrom(baseDir: string, p: string): string {
  return isAbsolute(p) ? p : resolve(baseDir, p);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function requirePositiveInt(value: unknown, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} 必须为正整数: ${JSON.stringify(value)}`);
  return n;
}

function copyTree(srcDir: string, dstDir: string, excludeTop: Set<string> = new Set()): void {
  if (!existsSync(srcDir)) throw new Error(`源目录不存在: ${srcDir}`);
  mkdirSync(dstDir, { recursive: true });
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    if (excludeTop.has(ent.name)) continue;
    const src = join(srcDir, ent.name);
    const dst = join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTree(src, dst);
    } else {
      copyFileSync(src, dst);
      chmodSync(dst, statSync(src).mode & 0o777);
    }
  }
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) visit(p);
      else out.push(p);
    }
  };
  visit(dir);
  return out.sort();
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function extractJsonObject(text: string): Json | null {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text)) !== null) candidates.push(m[1].trim());
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const c of candidates) {
    if (!c) continue;
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function parseJudgeScore(
  replyText: string,
  dimensions: string[],
  range: [number, number],
): { ok: boolean; scores: Json | null; notes: string | null; error: string | null } {
  const obj = extractJsonObject(replyText);
  if (!obj) return { ok: false, scores: null, notes: null, error: "回复中未找到可解析的 JSON 对象" };
  const rawScores = obj.scores;
  if (!rawScores || typeof rawScores !== "object" || Array.isArray(rawScores)) {
    return { ok: false, scores: null, notes: null, error: "JSON 缺少 scores 对象" };
  }
  const scores: Json = {};
  for (const dim of dimensions) {
    const v = rawScores[dim];
    if (typeof v !== "number" || !Number.isInteger(v) || v < range[0] || v > range[1]) {
      return {
        ok: false,
        scores: null,
        notes: null,
        error: `维度 ${dim} 分数非法: ${JSON.stringify(v)}（应为 ${range[0]}-${range[1]} 整数）`,
      };
    }
    scores[dim] = v;
  }
  const notes = typeof obj.notes === "string" ? obj.notes : null;
  return { ok: true, scores, notes, error: null };
}

function buildJudgePrompt(caseId: string, caseDir: string, rubricText: string, dimensions: string[], range: [number, number]): string {
  const scoreTemplate = dimensions.map((d) => `"${d}":0`).join(",");
  return [
    "你是独立盲评评审。只依据下列匿名材料按 rubric 打分，不要猜测或推断材料来源/分组。",
    `匿名编号: ${caseId}`,
    `材料目录: ${caseDir}`,
    "目录内文件：task.md（任务描述）、workdir/（最终工作目录）、accept.log（自动验收日志）、output.jsonl（脱敏会话导出）。",
    "",
    "## Rubric",
    rubricText.trim(),
    "",
    "## 输出要求",
    "只输出一个 JSON 对象，不要输出其他文字。格式：",
    `{"case_id":"${caseId}","scores":{${scoreTemplate}},"notes":"简要理由"}`,
    `每个维度必须是 ${range[0]}-${range[1]} 的整数。`,
  ].join("\n");
}

function writeJudgeUnavailable(
  outDir: string,
  resultsPath: string,
  reason: string,
  rubricPath: string,
  agent: string,
  model: string,
  flags: string[],
  bin: string,
  judgeConfigDir: string | null,
  cases: Array<{ caseId: string; caseDir: string }>,
  dimensions: string[],
  range: [number, number],
): string {
  const unavailablePath = `${outDir}.judge-unavailable.md`;
  const configPrefix = judgeConfigDir ? `OPENCODE_CONFIG_DIR=${shellQuote(judgeConfigDir)} ` : "";
  const configNote = judgeConfigDir
    ? `配置目录显式指定: ${judgeConfigDir}（OPENCODE_CONFIG_DIR）`
    : "配置目录继承用户默认 opencode 配置（不隔离，以便找到 agent/provider 配置）";
  const lines = [
    "# 盲评执行未完成（真实 judge 不可用）",
    "",
    `- 时间: ${new Date().toISOString()}`,
    `- 原因: ${reason}`,
    `- 未生成打分结果: ${resultsPath}（不伪造结果）`,
    `- 盲评包: ${outDir}`,
    `- Rubric: ${rubricPath}`,
    `- 配置取舍: ${configNote}`,
    "",
    "## 手动执行命令（每例独立会话、独立 OPENCODE_DB/数据目录、clean cwd；配置不隔离）",
    "",
  ];
  for (const c of cases) {
    const prompt = buildJudgePrompt(c.caseId, c.caseDir, readFileSync(rubricPath, "utf8"), dimensions, range);
    lines.push(
      "```sh",
      `tmp=$(mktemp -d "\${TMPDIR:-/tmp}/pe-judge-manual-XXXXXX")`,
      `mkdir -p "$tmp/cwd" "$tmp/xdg-data" "$tmp/xdg-state" "$tmp/xdg-cache"`,
      `cd "$tmp/cwd"`,
      `${configPrefix}XDG_DATA_HOME="$tmp/xdg-data" XDG_STATE_HOME="$tmp/xdg-state" XDG_CACHE_HOME="$tmp/xdg-cache" OPENCODE_DB="$tmp/opencode.db" \\`,
      `  ${[bin, "run", ...flags, "--agent", agent, "--model", model, prompt].map((s) => JSON.stringify(s)).join(" ")}`,
      "```",
      "",
    );
  }
  writeFileSync(unavailablePath, lines.join("\n") + "\n");
  return unavailablePath;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const configPath = resolve(args.config);
  const configText = readFileSync(configPath, "utf8");
  const cfg: Json = JSON.parse(configText);
  const configDir = dirname(configPath);
  const fixturesDir = resolveFrom(configDir, cfg.paths.fixtures_dir);
  const runsDir = args.runsDir ?? resolveFrom(configDir, cfg.paths.runs_dir);
  const bpCfg = cfg.blind_pack || {};
  if (!existsSync(runsDir)) throw new Error(`runs_dir 不存在: ${runsDir}`);

  const patternsRaw = bpCfg.forbidden_patterns;
  if (!Array.isArray(patternsRaw) || patternsRaw.length === 0) {
    throw new Error("blind_pack.forbidden_patterns 未配置或为空");
  }
  const forbidden: Array<{ source: string; re: RegExp }> = patternsRaw.map((p: Json) => ({
    source: String(p),
    re: new RegExp(String(p), "i"),
  }));
  const forbiddenFiles = new Set(["manifest.json", "prompt.txt"]);

  const rubricPath = resolveFrom(configDir, bpCfg.rubric_file ?? "rubric.md");
  if (!existsSync(rubricPath)) throw new Error(`rubric 文件不存在: ${rubricPath}`);

  const seed = Number(bpCfg.seed);
  if (!Number.isInteger(seed)) throw new Error(`blind_pack.seed 必须为整数: ${JSON.stringify(bpCfg.seed)}`);

  const ts = new Date().toISOString();
  const slug = ts.replace(/[-:.]/g, "");
  const outDir = args.out ?? join(runsDir, `blind-pack-${slug}`);
  const mappingPath = args.mapping ?? `${outDir}.mapping.json`;
  const resultsPath = args.results ?? `${outDir}.judge-results.json`;
  if (isInside(outDir, mappingPath)) throw new Error(`mapping 必须位于 pack 目录之外: ${mappingPath}`);
  if (isInside(outDir, resultsPath)) throw new Error(`judge results 必须位于 pack 目录之外: ${resultsPath}`);
  if (existsSync(outDir)) throw new Error(`pack 输出目录已存在（不覆盖已有证据）: ${outDir}`);

  const fixtureById = new Map<string, Json>();
  for (const f of cfg.fixtures || []) fixtureById.set(f.id, f);

  const runDirs = readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const selected: Array<{
    name: string;
    dir: string;
    manifest: Json;
    workDir: string;
    taskPath: string;
  }> = [];
  for (const name of runDirs) {
    const dir = join(runsDir, name);
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    const manifest: Json = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest.dry_run === true || manifest.status === "dry_run") continue;
    if (!manifest.fixture) continue;
    const fixtureCfg = fixtureById.get(String(manifest.fixture));
    if (!fixtureCfg) throw new Error(`fixture 未在配置中找到: ${manifest.fixture}（run=${name}）`);
    const fixtureDir = resolveFrom(fixturesDir, fixtureCfg.dir);
    const taskPath = join(fixtureDir, fixtureCfg.task);
    if (!existsSync(taskPath)) throw new Error(`fixture task 不存在: ${taskPath}`);
    const workDir = manifest.isolation?.work_dir ? String(manifest.isolation.work_dir) : "";
    if (!workDir || !existsSync(workDir)) throw new Error(`run ${name} 的 work_dir 不存在: ${workDir}`);
    selected.push({ name, dir, manifest, workDir, taskPath });
  }
  if (!selected.length) throw new Error(`runs_dir 中没有可打包的 run: ${runsDir}`);

  const ordered = seededShuffle(selected, seed);
  const cases = ordered.map((r, i) => ({
    caseId: `case-${String(i + 1).padStart(2, "0")}`,
    ...r,
  }));

  mkdirSync(outDir, { recursive: true });
  const indexCases: Json[] = [];
  for (const c of cases) {
    const caseDir = join(outDir, "cases", c.caseId);
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, "task.md"), readFileSync(c.taskPath, "utf8"));
    copyTree(c.workDir, join(caseDir, "workdir"), new Set([".git"]));
    const acceptSrc = join(c.dir, "accept.log");
    const acceptText = existsSync(acceptSrc) ? readFileSync(acceptSrc, "utf8") : "";
    writeFileSync(join(caseDir, "accept.log"), redact(acceptText));
    const outputSrc = join(c.dir, "output.jsonl");
    const outputText = existsSync(outputSrc) ? readFileSync(outputSrc, "utf8") : "";
    writeFileSync(join(caseDir, "output.jsonl"), redact(outputText));
    indexCases.push({
      case_id: c.caseId,
      task: "task.md",
      workdir: "workdir",
      accept_log: "accept.log",
      output: "output.jsonl",
    });
  }
  writeFileSync(
    join(outDir, bpCfg.index_file ?? "index.json"),
    JSON.stringify({ schema_version: cfg.schema_version ?? null, cases: indexCases }, null, 2) + "\n",
  );

  // 断言 pack 中不含 arm/bundle 字样或身份文件
  const violations: string[] = [];
  const packFiles = walkFiles(outDir);
  for (const file of packFiles) {
    const rel = relative(outDir, file);
    if (forbiddenFiles.has(basename(file))) {
      violations.push(`${rel}: 禁止的身份文件 ${basename(file)}`);
    }
    const text = readFileSync(file, "utf8");
    for (const { source, re } of forbidden) {
      if (re.test(rel)) violations.push(`${rel}: 路径命中禁止模式 /${source}/`);
      if (re.test(text)) violations.push(`${rel}: 内容命中禁止模式 /${source}/`);
    }
  }
  if (violations.length) {
    rmSync(outDir, { recursive: true, force: true });
    throw new Error(`E_BLIND_PACK_IDENTITY: pack 含身份字段，已删除输出:\n${violations.join("\n")}`);
  }

  const mapping = {
    schema_version: cfg.schema_version ?? null,
    ts,
    pack_dir: outDir,
    seed,
    cases: cases.map((c) => ({
      case_id: c.caseId,
      run_id: c.manifest.run_id ?? null,
      arm: c.manifest.arm ?? null,
      arm_type: c.manifest.arm_type ?? null,
      bundle_id: c.manifest.bundle_id ?? null,
      bundle_version: c.manifest.bundle_version ?? null,
      bundle_hash: c.manifest.bundle_hash ?? null,
      fixture: c.manifest.fixture ?? null,
      fixture_rep: c.manifest.fixture_rep ?? null,
      snapshot_sha: c.manifest.snapshot_sha ?? null,
      status: c.manifest.status ?? null,
      accept_rc: c.manifest.accept_rc ?? null,
      source_run_dir: c.dir,
    })),
    identity_scan: {
      passed: true,
      files_scanned: packFiles.length,
      patterns: forbidden.map((f) => f.source),
      forbidden_files: [...forbiddenFiles],
    },
  };
  writeFileSync(mappingPath, JSON.stringify(mapping, null, 2) + "\n");
  console.log(`blind-pack out=${outDir} cases=${cases.length} mapping=${mappingPath}`);

  if (!args.judge) return 0;

  const oc = cfg.opencode || {};
  const judgeCfg = bpCfg.judge || {};
  const bin = String(judgeCfg.bin ?? oc.bin ?? "opencode");
  const agent = String(judgeCfg.agent ?? oc.agent ?? "");
  const model = String(judgeCfg.model ?? oc.model ?? "");
  const flags = Array.isArray(judgeCfg.run_flags)
    ? judgeCfg.run_flags.map(String)
    : Array.isArray(oc.run_flags)
      ? oc.run_flags.map(String)
      : [];
  if (!agent || !model) throw new Error("judge/opencode agent/model 未配置");
  const timeoutMs = requirePositiveInt(judgeCfg.timeout_ms ?? cfg.timeout_ms, "judge.timeout_ms");
  const helpTimeoutMs = requirePositiveInt(oc.help_timeout_ms, "opencode.help_timeout_ms");
  const maxBuffer = requirePositiveInt(judgeCfg.max_buffer_bytes ?? oc.max_buffer_bytes, "judge.max_buffer_bytes");
  const replyMax = requirePositiveInt(judgeCfg.reply_summary_max_chars, "blind_pack.judge.reply_summary_max_chars");
  const tmpPrefix = String(judgeCfg.tmp_prefix ?? "pe-judge-");
  if (!tmpPrefix) throw new Error("blind_pack.judge.tmp_prefix 不能为空");
  // 配置目录：默认 null=继承用户默认 opencode 配置（不隔离配置目录，否则会看不到
  // agent/provider 配置，典型报错 Agent not found）；显式配置时经 OPENCODE_CONFIG_DIR 指定。
  const configDirRaw = judgeCfg.config_dir;
  let judgeConfigDir: string | null = null;
  if (configDirRaw !== null && configDirRaw !== undefined) {
    if (typeof configDirRaw !== "string") {
      throw new Error(`blind_pack.judge.config_dir 必须为字符串或 null: ${JSON.stringify(configDirRaw)}`);
    }
    if (configDirRaw.length > 0) {
      judgeConfigDir = resolveFrom(configDir, configDirRaw);
      if (!existsSync(judgeConfigDir) || !statSync(judgeConfigDir).isDirectory()) {
        throw new Error(`blind_pack.judge.config_dir 不存在或不是目录: ${judgeConfigDir}`);
      }
    }
  }
  const dimensionsRaw = judgeCfg.dimensions;
  if (!Array.isArray(dimensionsRaw) || dimensionsRaw.length === 0) {
    throw new Error("blind_pack.judge.dimensions 未配置或为空");
  }
  const dimensions = dimensionsRaw.map((d: Json) => String(d));
  const rangeRaw = judgeCfg.score_range;
  if (
    !Array.isArray(rangeRaw) ||
    rangeRaw.length !== 2 ||
    !Number.isInteger(rangeRaw[0]) ||
    !Number.isInteger(rangeRaw[1]) ||
    rangeRaw[0] > rangeRaw[1]
  ) {
    throw new Error(`blind_pack.judge.score_range 非法: ${JSON.stringify(rangeRaw)}`);
  }
  const range: [number, number] = [rangeRaw[0], rangeRaw[1]];
  const rubricText = readFileSync(rubricPath, "utf8");

  const helpEnv: Record<string, string | undefined> = { ...process.env };
  for (const k of cfg.isolation?.unset_env || []) delete helpEnv[k];
  if (oc.env && typeof oc.env === "object") {
    for (const [k, v] of Object.entries(oc.env)) helpEnv[k] = String(v);
  }
  if (judgeCfg.env && typeof judgeCfg.env === "object") {
    for (const [k, v] of Object.entries(judgeCfg.env)) helpEnv[k] = String(v);
  }
  if (judgeConfigDir) helpEnv.OPENCODE_CONFIG_DIR = judgeConfigDir;
  const help = runOpencodeHelp(bin, helpTimeoutMs, helpEnv);
  if (!help.ok) {
    const reason = `opencode run --help 不可用: ${help.error ?? "unknown"}`;
    const unavailablePath = writeJudgeUnavailable(
      outDir,
      resultsPath,
      reason,
      rubricPath,
      agent,
      model,
      flags,
      bin,
      judgeConfigDir,
      cases.map((c) => ({ caseId: c.caseId, caseDir: join(outDir, "cases", c.caseId) })),
      dimensions,
      range,
    );
    console.error(`judge 不可用（${reason}），未生成打分结果；已写说明与手动命令: ${unavailablePath}`);
    return 2;
  }

  const results: Json[] = [];
  for (const c of cases) {
    const caseDir = join(outDir, "cases", c.caseId);
    const prompt = buildJudgePrompt(c.caseId, caseDir, rubricText, dimensions, range);
    const judgeTmp = mkdtempSync(join(tmpdir(), tmpPrefix));
    const cleanCwd = join(judgeTmp, "cwd");
    const dataDir = join(judgeTmp, "xdg-data");
    const stateDir = join(judgeTmp, "xdg-state");
    const cacheDir = join(judgeTmp, "xdg-cache");
    for (const d of [cleanCwd, dataDir, stateDir, cacheDir]) mkdirSync(d, { recursive: true });
    const dbPath = join(judgeTmp, "opencode.db");
    const childEnv: Record<string, string | undefined> = { ...process.env };
    for (const k of cfg.isolation?.unset_env || []) delete childEnv[k];
    if (oc.env && typeof oc.env === "object") {
      for (const [k, v] of Object.entries(oc.env)) childEnv[k] = String(v);
    }
    if (judgeCfg.env && typeof judgeCfg.env === "object") {
      for (const [k, v] of Object.entries(judgeCfg.env)) childEnv[k] = String(v);
    }
    // 不覆写 XDG_CONFIG_HOME：默认继承用户 opencode 配置（agent/provider 等）；
    // 仅显式配置 judge.config_dir 时设置 OPENCODE_CONFIG_DIR。
    if (judgeConfigDir) childEnv.OPENCODE_CONFIG_DIR = judgeConfigDir;
    childEnv.XDG_DATA_HOME = dataDir;
    childEnv.XDG_STATE_HOME = stateDir;
    childEnv.XDG_CACHE_HOME = cacheDir;
    childEnv.OPENCODE_DB = dbPath;
    const argv = ["run", ...flags, "--agent", agent, "--model", model, prompt];
    const started = Date.now();
    const res = spawnSync(bin, argv, {
      cwd: cleanCwd,
      env: childEnv as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer,
    });
    const elapsedMs = Date.now() - started;
    const stdout = String(res.stdout ?? "");
    const meta = parseOutputMeta(stdout);
    const redactOn = cfg.evidence?.redact !== false;
    const safeReply = redactOn ? redact(meta.replyText) : meta.replyText;
    const timedOut = (res.error as any)?.code === "ETIMEDOUT";
    let status = "scored";
    let error: string | null = null;
    let parseError: string | null = null;
    let scores: Json = null;
    let notes: string | null = null;
    if (timedOut) {
      status = "timeout";
      error = `judge timeout after ${timeoutMs}ms`;
    } else if (res.error && typeof res.status !== "number") {
      status = "error";
      error = `judge spawn error: ${res.error.message}`;
    } else if (res.status !== 0) {
      status = "error";
      error = `judge exit ${res.status}`;
    } else {
      const parsed = parseJudgeScore(meta.replyText, dimensions, range);
      if (parsed.ok) {
        scores = parsed.scores;
        notes = parsed.notes ? (redactOn ? redact(parsed.notes) : parsed.notes) : null;
      } else {
        status = "unparseable";
        parseError = parsed.error;
      }
    }
    if (error && redactOn) error = redact(error);
    results.push({
      case_id: c.caseId,
      status,
      scores,
      notes: notes ? truncate(notes, replyMax) : null,
      reply_summary: truncate(safeReply.trim(), replyMax),
      session_id: meta.sessionId,
      tokens: meta.tokens,
      elapsed_ms: elapsedMs,
      tool_calls: meta.toolCalls,
      exit_status: typeof res.status === "number" ? res.status : null,
      error,
      parse_error: parseError,
    });
    rmSync(judgeTmp, { recursive: true, force: true });
    console.log(`judge case=${c.caseId} status=${status}`);
  }

  const summary = { scored: 0, unparseable: 0, error: 0, timeout: 0, total: results.length };
  for (const r of results) summary[r.status as "scored" | "unparseable" | "error" | "timeout"]++;
  const judgeResults = {
    schema_version: cfg.schema_version ?? null,
    ts: new Date().toISOString(),
    pack_dir: outDir,
    rubric_file: bpCfg.rubric_file ?? "rubric.md",
    judge: {
      agent,
      model,
      dimensions,
      score_range: range,
      config_dir: judgeConfigDir,
      config_source: judgeConfigDir ? "judge.config_dir" : "inherited",
    },
    results,
    summary,
  };
  writeFileSync(resultsPath, JSON.stringify(judgeResults, null, 2) + "\n");
  console.log(`judge results=${resultsPath} scored=${summary.scored}/${summary.total}`);
  return summary.scored === summary.total ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e: any) => {
    console.error(redact(String(e?.stack ?? e)));
    process.exit(1);
  });
