#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseOutputMeta, redact, runOpencodeHelp, sha256 } from "./eval-lib.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(SCRIPT_DIR, "pilot.config.json");

type Json = any;

interface CliArgs {
  config: string;
  run: string | null;
  mode: string | null;
  out: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { config: DEFAULT_CONFIG, run: null, mode: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") {
      const next = argv[++i];
      if (!next) throw new Error("--config 需要一个路径");
      args.config = resolve(next);
    } else if (a.startsWith("--config=")) {
      args.config = resolve(a.slice("--config=".length));
    } else if (a === "--run") {
      const next = argv[++i];
      if (!next) throw new Error("--run 需要一个 run 目录");
      args.run = resolve(next);
    } else if (a.startsWith("--run=")) {
      args.run = resolve(a.slice("--run=".length));
    } else if (a === "--mode") {
      const next = argv[++i];
      if (!next) throw new Error("--mode 需要 same_session / cross_session / both");
      args.mode = next;
    } else if (a.startsWith("--mode=")) {
      args.mode = a.slice("--mode=".length);
    } else if (a === "--out") {
      const next = argv[++i];
      if (!next) throw new Error("--out 需要一个路径");
      args.out = resolve(next);
    } else if (a.startsWith("--out=")) {
      args.out = resolve(a.slice("--out=".length));
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return args;
}

function requirePositiveInt(value: unknown, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} 必须为正整数: ${JSON.stringify(value)}`);
  return n;
}

function requireNonNegativeInt(value: unknown, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} 必须为非负整数: ${JSON.stringify(value)}`);
  return n;
}

function loadSteps(cfg: Json): Array<{ id: string; order: number; text: string }> {
  const raw = cfg.probes?.steps;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("probes.steps 未配置或为空");
  const steps = raw.map((s: Json, idx: number) => ({
    id: String(s.id ?? ""),
    order: Number(s.order ?? idx + 1),
    text: String(s.text ?? ""),
  }));
  const ids = new Set<string>();
  const orders = new Set<number>();
  for (const s of steps) {
    if (!s.id) throw new Error("probes.steps 存在空 id");
    if (!s.text) throw new Error(`probe ${s.id} 缺少 text`);
    if (!Number.isInteger(s.order) || s.order < 1) throw new Error(`probe ${s.id} order 非法: ${s.order}`);
    if (ids.has(s.id)) throw new Error(`probes.steps id 重复: ${s.id}`);
    if (orders.has(s.order)) throw new Error(`probes.steps order 重复: ${s.order}`);
    ids.add(s.id);
    orders.add(s.order);
  }
  return steps.sort((a, b) => a.order - b.order);
}

function loadModes(cfg: Json, cliMode: string | null): string[] {
  let modes: string[];
  if (cliMode) {
    modes = cliMode === "both" ? ["same_session", "cross_session"] : [cliMode];
  } else {
    const cfgModes = cfg.probes?.modes;
    if (!Array.isArray(cfgModes) || cfgModes.length === 0) throw new Error("probes.modes 未配置或为空");
    modes = cfgModes.map(String);
  }
  for (const m of modes) {
    if (m !== "same_session" && m !== "cross_session") {
      throw new Error(`未知 probe mode: ${m}`);
    }
  }
  return modes;
}

function buildEnv(cfg: Json, manifest: Json): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of cfg.isolation?.unset_env || []) delete env[k];
  if (cfg.opencode?.env && typeof cfg.opencode.env === "object") {
    for (const [k, v] of Object.entries(cfg.opencode.env)) env[k] = String(v);
  }
  const iso = manifest.isolation || {};
  if (iso.xdg_data_home) env.XDG_DATA_HOME = String(iso.xdg_data_home);
  if (iso.xdg_state_home) env.XDG_STATE_HOME = String(iso.xdg_state_home);
  if (iso.xdg_cache_home) env.XDG_CACHE_HOME = String(iso.xdg_cache_home);
  if (iso.xdg_config_home) env.XDG_CONFIG_HOME = String(iso.xdg_config_home);
  if (iso.db_path) env.OPENCODE_DB = String(iso.db_path);
  return env;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.run) throw new Error("用法: probes.ts --config <pilot.config.json> --run <run-dir> [--mode same_session|cross_session|both] [--out <probes.jsonl>]");
  const configPath = resolve(args.config);
  const configText = readFileSync(configPath, "utf8");
  const cfg: Json = JSON.parse(configText);
  const probesCfg = cfg.probes;
  if (!probesCfg) throw new Error("配置缺少 probes 段");

  const steps = loadSteps(cfg);
  const modes = loadModes(cfg, args.mode);
  const replyMax = requirePositiveInt(probesCfg.reply_summary_max_chars, "probes.reply_summary_max_chars");
  const extraMinTool = requireNonNegativeInt(probesCfg.extra_turns?.min_tool_calls, "probes.extra_turns.min_tool_calls");
  const extraMinSteps = requirePositiveInt(probesCfg.extra_turns?.min_step_finish, "probes.extra_turns.min_step_finish");
  const overMinTool = requireNonNegativeInt(probesCfg.over_selfcheck?.min_tool_calls, "probes.over_selfcheck.min_tool_calls");
  const markersRaw = probesCfg.over_selfcheck?.markers;
  if (!Array.isArray(markersRaw)) throw new Error("probes.over_selfcheck.markers 必须为数组");
  const markers = markersRaw.map((m: Json) => String(m)).filter((m: string) => m.length > 0);

  const runDir = args.run;
  const manifestPath = join(runDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`run 缺少 manifest.json: ${manifestPath}`);
  const manifest: Json = JSON.parse(readFileSync(manifestPath, "utf8"));
  const iso = manifest.isolation || {};
  const workDir = iso.work_dir ? String(iso.work_dir) : "";
  if (!workDir || !existsSync(workDir)) throw new Error(`run 的 work_dir 不存在: ${workDir}`);
  for (const p of [
    iso.xdg_data_home,
    iso.xdg_state_home,
    iso.xdg_cache_home,
    iso.xdg_config_home,
    iso.db_path ? dirname(String(iso.db_path)) : null,
  ]) {
    if (p) mkdirSync(String(p), { recursive: true });
  }

  const oc = cfg.opencode || {};
  const bin = String(oc.bin ?? "opencode");
  const runFlags = Array.isArray(oc.run_flags) ? oc.run_flags.map(String) : [];
  const agent = String(oc.agent ?? "");
  const model = String(oc.model ?? "");
  if (!agent || !model) throw new Error("opencode.agent / opencode.model 未配置");
  const timeoutMs = requirePositiveInt(cfg.timeout_ms, "timeout_ms");
  const helpTimeoutMs = requirePositiveInt(oc.help_timeout_ms, "opencode.help_timeout_ms");
  const maxBuffer = requirePositiveInt(oc.max_buffer_bytes, "opencode.max_buffer_bytes");
  const redactOn = cfg.evidence?.redact !== false;

  const outPath = args.out ?? join(runDir, "probes.jsonl");
  mkdirSync(dirname(outPath), { recursive: true });

  const childEnv = buildEnv(cfg, manifest);
  const help = runOpencodeHelp(bin, helpTimeoutMs, childEnv);
  const inputSessionId = typeof manifest.session_id === "string" && manifest.session_id ? manifest.session_id : null;

  let failures = 0;
  for (const mode of modes) {
    for (const step of steps) {
      let sessionArgs: string[] = [];
      let sessionFlag: string | null = null;
      let degraded = false;
      let degradedReason: string | null = null;
      if (mode === "same_session") {
        if (inputSessionId && help.supportsSession) {
          sessionArgs = ["--session", inputSessionId];
          sessionFlag = "--session";
        } else if (help.supportsContinue) {
          sessionArgs = ["--continue"];
          sessionFlag = "--continue";
        } else if (!help.ok) {
          degraded = true;
          degradedReason = `opencode run --help 不可用: ${help.error ?? "unknown"}`;
        } else if (!inputSessionId) {
          degraded = true;
          degradedReason = "manifest 缺少 session_id 且 --continue 不可用";
        } else {
          degraded = true;
          degradedReason = "opencode run --help 未列出 --session/--continue";
        }
      }
      const sameSession = mode === "same_session" && !degraded;
      const argv = [
        "run",
        ...runFlags,
        "--agent",
        agent,
        "--model",
        model,
        ...sessionArgs,
        step.text,
      ];
      const started = Date.now();
      const res = spawnSync(bin, argv, {
        cwd: workDir,
        env: childEnv as NodeJS.ProcessEnv,
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer,
      });
      const elapsedMs = Date.now() - started;
      const stdout = String(res.stdout ?? "");
      const meta = parseOutputMeta(stdout);
      const rawReply = meta.replyText.trim();
      const safeReply = redactOn ? redact(rawReply) : rawReply;
      const summary = truncate(safeReply, replyMax);
      const markerText = safeReply.toLowerCase();
      const matched = markers.filter((m: string) => markerText.includes(m.toLowerCase()));

      const timedOut = (res.error as any)?.code === "ETIMEDOUT";
      let status = "ok";
      let error: string | null = null;
      if (timedOut) {
        status = "timeout";
        error = `opencode timeout after ${timeoutMs}ms`;
      } else if (res.error && typeof res.status !== "number") {
        status = "error";
        error = `opencode spawn error: ${res.error.message}`;
      } else if (res.status !== 0) {
        status = "error";
        error = `opencode exit ${res.status}`;
      }
      if (error && redactOn) error = redact(error);

      // 明确语义：tool_calls >= min_tool_calls（仅当阈值 >0）或 step_finish_count >= min_step_finish
      const extraTurnsByTool = extraMinTool > 0 && meta.toolCalls >= extraMinTool;
      const extraTurnsBySteps = meta.stepFinishCount >= extraMinSteps;
      const extraTurnsFinal = extraTurnsByTool || extraTurnsBySteps;
      const overSelfcheck = matched.length > 0 || (overMinTool > 0 && meta.toolCalls >= overMinTool);

      const record: Json = {
        schema_version: cfg.schema_version ?? null,
        ts: new Date().toISOString(),
        dry_run: false,
        run_id: manifest.run_id ?? null,
        fixture: manifest.fixture ?? null,
        arm: manifest.arm ?? null,
        probe_id: step.id,
        probe_order: step.order,
        probe_text: step.text,
        prompt_sha: sha256(step.text),
        mode,
        same_session: sameSession,
        degraded,
        degraded_reason: degraded ? degradedReason : null,
        session_flag: sessionFlag,
        input_session_id: inputSessionId,
        session_id: meta.sessionId,
        status,
        exit_status: typeof res.status === "number" ? res.status : null,
        timed_out: timedOut,
        error,
        reply_summary: summary,
        reply_chars: rawReply.length,
        tokens: meta.tokens,
        elapsed_ms: elapsedMs,
        tool_calls: meta.toolCalls,
        step_finish_count: meta.stepFinishCount,
        output_parse_errors: meta.parseErrors,
        extra_turns: extraTurnsFinal,
        extra_turns_detail: {
          tool_calls: meta.toolCalls,
          step_finish_count: meta.stepFinishCount,
          min_tool_calls: extraMinTool,
          min_step_finish: extraMinSteps,
        },
        over_selfcheck: overSelfcheck,
        over_selfcheck_markers: matched,
        over_selfcheck_detail: {
          markers,
          min_tool_calls: overMinTool,
          tool_calls: meta.toolCalls,
          matched,
        },
      };
      const line = redactOn ? redact(JSON.stringify(record)) : JSON.stringify(record);
      appendFileSync(outPath, line + "\n");
      if (status !== "ok") failures++;
      console.log(
        `probe mode=${mode}${degraded ? "(degraded)" : ""} id=${step.id} status=${status} session=${meta.sessionId ?? "null"} file=${outPath}`,
      );
    }
  }
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e: any) => {
    console.error(redact(String(e?.stack ?? e)));
    process.exit(1);
  });
