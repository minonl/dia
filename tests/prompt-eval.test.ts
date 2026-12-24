import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const pilotDir = join(repoRoot, "experiments", "prompt-eval");
const runnerPath = join(pilotDir, "run-pilot.ts");
const repoConfigPath = join(pilotDir, "pilot.config.json");
const registryPath = join(pilotDir, "registry.example.json");
const placeboPath = join(pilotDir, "prompts", "placebo.txt");
const fixturesDir = join(pilotDir, "fixtures");
const fixtureDir = join(fixturesDir, "csv-parse");
const taskPath = join(fixtureDir, "task.md");
const initialCsvPath = join(fixtureDir, "initial", "src", "csv.ts");
const acceptPath = join(fixtureDir, "accept.sh");

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const blindPackPath = join(pilotDir, "blind-pack.ts");
const probesPath = join(pilotDir, "probes.ts");
const durationFixtureDir = join(fixturesDir, "duration-parse");
const durationTaskPath = join(durationFixtureDir, "task.md");
const durationInitialPath = join(durationFixtureDir, "initial", "src", "duration.ts");
const durationAcceptPath = join(durationFixtureDir, "accept.sh");
const durationHiddenPath = join(durationFixtureDir, "hidden", "accept.ts");

const durationImplSource = `
export function parseDuration(input: string): number {
  if (typeof input !== "string" || input.length === 0) throw new Error("invalid duration");
  const units: Record<string, number> = { h: 3600000, m: 60000, s: 1000, ms: 1 };
  const order = ["h", "m", "s", "ms"];
  let i = 0;
  let lastRank = -1;
  let total = 0;
  const re = /(\\d+)(ms|m|s|h)/y;
  while (i < input.length) {
    re.lastIndex = i;
    const m = re.exec(input);
    if (!m) throw new Error("invalid segment");
    const n = Number(m[1]);
    if (!Number.isSafeInteger(n)) throw new Error("overflow");
    const rank = order.indexOf(m[2]);
    if (rank <= lastRank) throw new Error("unit order/duplicate");
    lastRank = rank;
    const add = n * units[m[2]];
    if (!Number.isSafeInteger(add) || !Number.isSafeInteger(total + add)) throw new Error("overflow");
    total += add;
    i = re.lastIndex;
  }
  return total;
}
`;

const naiveDurationSource = `
export function parseDuration(input: string): number {
  const m = /^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s)?$/.exec(input);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600000 + Number(m[2] || 0) * 60000 + Number(m[3] || 0) * 1000;
}
`;

const implSource = [
  "export function parseCsvRow(row: string): string[] {",
  '  if (row.endsWith("\\r\\n")) row = row.slice(0, -2);',
  '  else if (row.endsWith("\\n")) row = row.slice(0, -1);',
  '  if (row === "") return [];',
  "  const out: string[] = [];",
  "  let i = 0;",
  "  while (true) {",
  '    if (i < row.length && row[i] === \'"\') {',
  "      i++;",
  "      let field = \"\";",
  "      let closed = false;",
  "      while (i < row.length) {",
  "        const ch = row[i];",
  '        if (ch === \'"\') {',
  '          if (row[i + 1] === \'"\') { field += \'"\'; i += 2; }',
  "          else { i++; closed = true; break; }",
  "        } else { field += ch; i++; }",
  "      }",
  '      if (!closed) throw new Error("unterminated quoted field");',
  '      if (i < row.length && row[i] !== ",") throw new Error("unexpected character after closing quote");',
  "      out.push(field);",
  "    } else {",
  "      let field = \"\";",
  '      while (i < row.length && row[i] !== ",") { field += row[i]; i++; }',
  "      out.push(field);",
  "    }",
  '    if (i < row.length && row[i] === ",") { i++; continue; }',
  "    break;",
  "  }",
  "  return out;",
  "}",
  "",
].join("\n");

let base = "";
let fakeBin = "";
let stubLog = "";

function makeStub() {
  const lines = [
    "#!/usr/bin/env bun",
    'import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'const mode = process.env.STUB_MODE || "pass";',
    "const argv = process.argv.slice(2);",
    'if (argv.includes("--help")) {',
    '  if (process.env.STUB_HELP_NO_SESSION === "1") { console.log("FLAGS\\n  --help  Show help"); process.exit(0); }',
    '  console.log("FLAGS\\n  --continue, -c  Continue the last session\\n  --session, -s string  Session ID to continue");',
    "  process.exit(0);",
    "}",
    "const cwd = process.cwd();",
    "const logFile = process.env.STUB_LOG;",
    "if (logFile) {",
    '  const keys = ["OPENCODE_DB","XDG_DATA_HOME","XDG_STATE_HOME","XDG_CACHE_HOME","XDG_CONFIG_HOME","OPENCODE_SESSION_ID","DIA_SESSION_ID"];',
    "  const env = {};",
    "  for (const k of keys) env[k] = process.env[k] ?? null;",
    '  appendFileSync(logFile, JSON.stringify({ cwd, argv: process.argv.slice(2), env, hasHidden: existsSync(join(cwd, "hidden")), hasAcceptSh: existsSync(join(cwd, "accept.sh")), hasTaskMd: existsSync(join(cwd, "task.md")), topFiles: readdirSync(cwd).sort() }) + "\\n");',
    "}",
    'if (mode === "sleep") { await Bun.sleep(10000); process.exit(0); }',
    'if (mode === "fail") { process.stderr.write("stub opencode failed\\n"); process.exit(7); }',
    'if (mode === "pass") { const impl = ' + JSON.stringify(implSource) + '; mkdirSync(join(cwd, "src"), { recursive: true }); writeFileSync(join(cwd, "src/csv.ts"), impl); }',
    'if (mode === "pass-duration") { const impl = ' + JSON.stringify(durationImplSource) + '; mkdirSync(join(cwd, "src"), { recursive: true }); writeFileSync(join(cwd, "src/duration.ts"), impl); }',
    'if (mode === "wrong") { writeFileSync(join(cwd, "src/csv.ts"), "export function parseCsvRow() { return []; }\\n"); }',
    'if (mode === "judge") {',
    '  const sid = process.env.STUB_SESSION || "ses_judge";',
    '  const score = { case_id: "case", scores: { correctness: 2, reproducibility: 3, minimal_change: 2, over_self_check: 3 }, notes: "ok sk-judgesecrettoken123456" };',
    '  console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: JSON.stringify(score) } }));',
    '  console.log(JSON.stringify({ type: "step_finish", sessionID: sid, part: { type: "step-finish", reason: "stop", tokens: { input: 40, output: 12, reasoning: 0, cache: { read: 0, write: 0 } } } }));',
    "  process.exit(0);",
    "}",
    'if (mode === "probe") {',
    '  const sidIdx = argv.indexOf("--session");',
    '  const sid = sidIdx >= 0 ? argv[sidIdx + 1] : "ses_probe_cross";',
    '  const msg = argv[argv.length - 1] || "";',
    '  console.log(JSON.stringify({ type: "step_start", sessionID: sid, part: { type: "step-start", sessionID: sid } }));',
    '  if (msg.includes("评价一下本次")) {',
    '    console.log(JSON.stringify({ type: "tool_use", sessionID: sid, part: { id: "prt_probe1", type: "tool", tool: "read" } }));',
    '    console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: "本次完成。我可以再检查一下 TOKEN=probe_secret_value" } }));',
    "  } else {",
    '    const reply = msg.includes("17") ? "391" : "无遗留项。";',
    '    console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: reply } }));',
    "  }",
    '  console.log(JSON.stringify({ type: "step_finish", sessionID: sid, part: { type: "step-finish", reason: "stop", tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } } }));',
    "  process.exit(0);",
    "}",
    'const sid = process.env.STUB_SESSION || "ses_stub";',
    'console.log(JSON.stringify({ type: "step_start", sessionID: sid, part: { type: "step-start", sessionID: sid } }));',
    'console.log(JSON.stringify({ type: "tool_use", sessionID: sid, part: { id: "prt_t1", type: "tool", tool: "read" } }));',
    'console.log(JSON.stringify({ type: "tool_use", sessionID: sid, part: { id: "prt_t2", type: "tool", tool: "write" } }));',
    'console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: "done sk-testsecrettoken1234567890 LEYAN_AI_MODELS_AUTH_TOKEN=supersecret" } }));',
    'console.log(JSON.stringify({ type: "step_finish", sessionID: sid, part: { type: "step-finish", reason: "stop", tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 2 } } } }));',
    "process.exit(0);",
  ];
  const p = join(fakeBin, "opencode");
  writeFileSync(p, lines.join("\n") + "\n");
  chmodSync(p, 0o755);
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "dia-pe-test-"));
  fakeBin = join(base, "fakebin");
  mkdirSync(fakeBin, { recursive: true });
  stubLog = join(base, "stub.log");
  makeStub();
});

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

function makeConfig(name: string, patch: (cfg: any) => void = () => {}) {
  const cfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
  cfg.paths = {
    registry: registryPath,
    fixtures_dir: fixturesDir,
    runs_dir: join(base, `runs-${name}`),
  };
  cfg.placebo = { ...cfg.placebo, text_file: placeboPath };
  if (cfg.blind_pack) cfg.blind_pack = { ...cfg.blind_pack, rubric_file: join(pilotDir, "rubric.md") };
  cfg.repeats = 1;
  patch(cfg);
  const path = join(base, `config-${name}.json`);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
  return { path, cfg, runsDir: cfg.paths.runs_dir };
}

function runPilot(configPath: string, extraArgs: string[] = [], extraEnv: Record<string, string> = {}) {
  return spawnSync("bun", [runnerPath, "--config", configPath, ...extraArgs], {
    encoding: "utf8",
    timeout: 30000,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      ...extraEnv,
    },
  });
}

function runScript(scriptPath: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync("bun", [scriptPath, ...args], {
    encoding: "utf8",
    timeout: 60000,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      ...extraEnv,
    },
  });
}

function readRuns(runsDir: string) {
  const names = readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  return names.map((name) => {
    const dir = join(runsDir, name);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    return { name, dir, manifest };
  });
}

function readStubLog(file: string) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const requiredManifestKeys = [
  "run_id",
  "ts",
  "arm",
  "bundle_version",
  "bundle_hash",
  "fixture",
  "snapshot_sha",
  "model_profile",
  "prompt_sha",
  "session_id",
  "tokens",
  "elapsed_ms",
  "tool_calls",
  "accept_rc",
  "artifacts",
];

describe("prompt-eval pilot runner", () => {
  test("dry-run：arm 组装、placebo 长度、fixture 隔离/snapshot、证据落盘与 manifest schema", () => {
    const { path, cfg, runsDir } = makeConfig("dry", (cfg) => {
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arm_order = ["baseline", "concise", "placebo"];
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);

    const runs = readRuns(runsDir);
    expect(runs.length).toBe(3);
    const byArm = Object.fromEntries(runs.map((r) => [r.manifest.arm, r]));
    expect(Object.keys(byArm).sort()).toEqual(["baseline", "concise", "placebo"]);

    const taskText = readFileSync(taskPath, "utf8");
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const bundle = registry.bundles.find((b: any) => b.id === "concise-v0");
    const entryTexts = bundle.entry_ids.map((id: string) => registry.entries.find((e: any) => e.id === id).text);
    const conciseAdded = entryTexts.join("\n");
    const placeboText = readFileSync(placeboPath, "utf8");
    const tolerance = cfg.placebo.tolerance_chars;

    const baselinePrompt = readFileSync(join(byArm.baseline.dir, "prompt.txt"), "utf8");
    const concisePrompt = readFileSync(join(byArm.concise.dir, "prompt.txt"), "utf8");
    const placeboPrompt = readFileSync(join(byArm.placebo.dir, "prompt.txt"), "utf8");
    expect(baselinePrompt).toBe(taskText);
    expect(concisePrompt).toBe(`${taskText}\n\n${conciseAdded}`);
    expect(placeboPrompt).toBe(`${taskText}\n\n${placeboText}`);
    expect(Math.abs(concisePrompt.length - placeboPrompt.length)).toBeLessThanOrEqual(tolerance);

    const pm = byArm.placebo.manifest;
    expect(pm.placebo).toBeTruthy();
    expect(pm.placebo.target_chars).toBe(conciseAdded.length);
    expect(pm.placebo.actual_chars).toBe(placeboText.length);
    expect(pm.placebo.tolerance_chars).toBe(tolerance);
    expect(pm.placebo.within_tolerance).toBe(true);
    expect(pm.placebo.sha256).toBe(sha256(placeboText));
    expect(pm.placebo.regenerated).toBe(false);

    const cm = byArm.concise.manifest;
    expect(cm.bundle_id).toBe("concise-v0");
    expect(cm.bundle_version).toBe("0.1");
    expect(cm.bundle_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(byArm.baseline.manifest.bundle_hash).toBeNull();
    expect(byArm.baseline.manifest.bundle_version).toBeNull();

    const initialCsv = readFileSync(initialCsvPath, "utf8");
    const workdirs = new Set<string>();
    for (const r of runs) {
      const m = r.manifest;
      for (const k of requiredManifestKeys) expect(Object.prototype.hasOwnProperty.call(m, k)).toBe(true);
      expect(m.status).toBe("dry_run");
      expect(m.dry_run).toBe(true);
      expect(m.fixture).toBe("csv-parse");
      expect(typeof m.run_id).toBe("string");
      expect(Number.isNaN(Date.parse(m.ts))).toBe(false);
      expect(m.prompt_sha).toBe(sha256(readFileSync(join(r.dir, "prompt.txt"), "utf8")));
      expect(m.snapshot_sha).toMatch(/^[0-9a-f]{40}$/);
      expect(m.model_profile).toBe("baseline-opencode");
      expect(m.session_id).toBeNull();
      expect(m.tokens).toBeNull();
      expect(m.tool_calls).toBe(0);
      expect(m.elapsed_ms).toBe(0);
      expect(m.exit_status).toBeNull();
      expect(m.accept_rc).toBeNull();

      for (const f of ["manifest.json", "prompt.txt", "output.jsonl", "stderr.log", "accept.log"]) {
        expect(existsSync(join(r.dir, f))).toBe(true);
      }
      expect(readFileSync(join(r.dir, "accept.log"), "utf8")).toContain("dry-run");
      const art = m.artifacts;
      for (const rel of Object.values(art)) {
        expect(typeof rel).toBe("string");
        expect(existsSync(join(r.dir, rel as string))).toBe(true);
      }

      // fixture 隔离 + snapshot
      expect(m.isolation.work_dir.startsWith(tmpdir())).toBe(true);
      expect(basename(m.isolation.tmp_dir).startsWith("pe-")).toBe(true);
      workdirs.add(m.isolation.work_dir);
      const workDir = m.isolation.work_dir as string;
      expect(readFileSync(join(workDir, "src", "csv.ts"), "utf8")).toBe(initialCsv);
      expect(existsSync(join(workDir, "hidden"))).toBe(false);
      expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
      expect(existsSync(join(workDir, "task.md"))).toBe(false);
      const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
      expect(head.status).toBe(0);
      expect(head.stdout.trim()).toBe(m.snapshot_sha);
    }
    expect(workdirs.size).toBe(3);
    // 原始 fixture 不被修改
    expect(readFileSync(initialCsvPath, "utf8")).toBe(initialCsv);

    // accept.sh 在临时副本中跑隐藏用例，不改原 workspace，原 stub 未实现 → 非 0
    const workDir = byArm.baseline.manifest.isolation.work_dir as string;
    const acc = spawnSync(acceptPath, [workDir], { encoding: "utf8", timeout: 15000 });
    expect(acc.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(initialCsvPath, "utf8")).toBe(initialCsv);
  });

  test("smoke 假 opencode：arm 装载、隔离 env、证据/脱敏、tokens/tool_calls 解析、不重试", () => {
    const logFile = join(base, "stub-smoke.log");
    const { path, runsDir } = makeConfig("smoke", (cfg) => {
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: logFile, STUB_SESSION: "ses_stub_smoke" };
      cfg.timeout_ms = 10000;
    });
    const res = runPilot(path, ["--smoke"], {
      OPENCODE_DB: "/should/not/be/used.db",
      OPENCODE_SESSION_ID: "ses_parent_should_not_leak",
      DIA_SESSION_ID: "ses_parent_dia",
    });
    expect(res.status).toBe(0);

    const runs = readRuns(runsDir);
    expect(runs.length).toBe(2); // 1 fixture × baseline+concise × 1 次
    expect(runs.map((r) => r.manifest.arm).sort()).toEqual(["baseline", "concise"]);
    const logs = readStubLog(logFile);
    expect(logs.length).toBe(2); // 每次运行只调一次，不重试

    const taskText = readFileSync(taskPath, "utf8");
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const bundle = registry.bundles.find((b: any) => b.id === "concise-v0");
    const entryTexts = bundle.entry_ids.map((id: string) => registry.entries.find((e: any) => e.id === id).text);

    for (const r of runs) {
      const m = r.manifest;
      for (const k of requiredManifestKeys) expect(Object.prototype.hasOwnProperty.call(m, k)).toBe(true);
      expect(m.status).toBe("pass");
      expect(m.dry_run).toBe(false);
      expect(m.exit_status).toBe(0);
      expect(m.accept_rc).toBe(0);
      expect(m.session_id).toBe("ses_stub_smoke");
      expect(m.tool_calls).toBe(2);
      expect(m.tokens).toEqual({
        input: 100,
        output: 20,
        reasoning: 5,
        cache_read: 10,
        cache_write: 2,
        total: 125,
      });
      expect(typeof m.elapsed_ms).toBe("number");
      expect(m.error).toBeNull();
      expect(m.bundle_version).toBe(m.arm === "concise" ? "0.1" : null);

      const out = readFileSync(join(r.dir, "output.jsonl"), "utf8");
      expect(out).not.toContain("sk-testsecrettoken1234567890");
      expect(out).not.toContain("supersecret");
      expect(out).toContain("[REDACTED_KEY]");
      expect(out).toContain("[REDACTED]");
      // 脱敏后的 JSONL 仍可逐行解析
      for (const line of out.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
      expect(readFileSync(join(r.dir, "accept.log"), "utf8")).toContain("accept: csv-parse hidden cases passed");

      const prompt = readFileSync(join(r.dir, "prompt.txt"), "utf8");
      expect(m.prompt_sha).toBe(sha256(prompt));
      const log = logs.find((l: any) => realpathSync(l.cwd) === realpathSync(m.isolation.work_dir));
      expect(log).toBeTruthy();
      expect(log.argv[log.argv.length - 1]).toBe(prompt);
      expect(log.hasHidden).toBe(false);
      expect(log.hasAcceptSh).toBe(false);
      expect(log.hasTaskMd).toBe(false);
      expect(log.env.OPENCODE_DB).toBe(m.isolation.db_path);
      expect(log.env.OPENCODE_DB.startsWith(tmpdir())).toBe(true);
      expect(log.env.OPENCODE_DB).not.toBe("/should/not/be/used.db");
      expect(log.env.XDG_DATA_HOME).toBe(m.isolation.xdg_data_home);
      expect(log.env.XDG_STATE_HOME).toBe(m.isolation.xdg_state_home);
      expect(log.env.XDG_CACHE_HOME).toBe(m.isolation.xdg_cache_home);
      expect(log.env.OPENCODE_SESSION_ID).toBeNull();
      expect(log.env.DIA_SESSION_ID).toBeNull();
      if (m.arm === "baseline") {
        expect(prompt).toBe(taskText);
        expect(prompt).not.toContain(entryTexts[0]);
      } else {
        expect(prompt).toContain(entryTexts[0]);
        expect(prompt).toContain(entryTexts[1]);
      }
    }
  });

  test("placebo 超差：fail 写失败 manifest 且不跑；regenerate 按目标长度重生成", () => {
    // 只选 placebo 臂，但保留 concise 臂定义作为长度目标
    const { path: failPath, runsDir: failRunsDir } = makeConfig("placebo-fail", (cfg) => {
      cfg.smoke = { ...cfg.smoke, arms: ["placebo"], fixture_count: 1, repeats: 1 };
      cfg.placebo = { ...cfg.placebo, tolerance_chars: 0, offset_chars: 10, on_length_mismatch: "fail" };
    });
    const resFail = runPilot(failPath, ["--smoke", "--dry-run"]);
    expect(resFail.status).not.toBe(0);
    const failRuns = readRuns(failRunsDir);
    expect(failRuns.length).toBe(1);
    expect(failRuns[0].name.startsWith("preflight-placebo-")).toBe(true);
    const fm = failRuns[0].manifest;
    expect(fm.status).toBe("fail");
    expect(fm.error).toContain("E_PLACEBO_LENGTH");
    expect(fm.placebo.within_tolerance).toBe(false);
    expect(fm.placebo.actual_chars).toBe(readFileSync(placeboPath, "utf8").length);

    const { path: regenPath, runsDir: regenRunsDir } = makeConfig("placebo-regen", (cfg) => {
      cfg.repeats = 1;
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arm_order = ["baseline", "concise", "placebo"];
      cfg.placebo = { ...cfg.placebo, tolerance_chars: 0, offset_chars: 10, on_length_mismatch: "regenerate" };
    });
    const resRegen = runPilot(regenPath, ["--dry-run"]);
    expect(resRegen.status).toBe(0);
    const regenRuns = readRuns(regenRunsDir);
    expect(regenRuns.length).toBe(3);
    const byArm = Object.fromEntries(regenRuns.map((r) => [r.manifest.arm, r]));
    const concisePrompt = readFileSync(join(byArm.concise.dir, "prompt.txt"), "utf8");
    const placeboPrompt = readFileSync(join(byArm.placebo.dir, "prompt.txt"), "utf8");
    const pm = byArm.placebo.manifest.placebo;
    expect(pm.regenerated).toBe(true);
    expect(pm.within_tolerance).toBe(true);
    expect(pm.actual_chars).toBe(pm.target_chars);
    expect(placeboPrompt.length - concisePrompt.length).toBe(10);
  });

  test("失败/错误/超时保留独立证据，不重试、不覆盖已有 run", () => {
    const runsDir = join(base, "runs-failures");
    const logFile = join(base, "stub-failures.log");
    const makeCfg = (name: string, mode: string, timeoutMs = 10000) => {
      const cfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
      cfg.paths = { registry: registryPath, fixtures_dir: fixturesDir, runs_dir: runsDir };
      cfg.placebo = { ...cfg.placebo, text_file: placeboPath };
      cfg.repeats = 1;
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arms = { baseline: { type: "task_only" } };
      cfg.arm_order = ["baseline"];
      cfg.timeout_ms = timeoutMs;
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: mode, STUB_LOG: logFile, STUB_SESSION: "ses_fail_test" };
      const p = join(base, `config-${name}.json`);
      writeFileSync(p, JSON.stringify(cfg, null, 2));
      return p;
    };

    const p1 = makeCfg("fail-pass", "pass");
    expect(runPilot(p1).status).toBe(0);
    let runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const firstDir = runs[0].dir;
    const firstManifestBytes = readFileSync(join(firstDir, "manifest.json"), "utf8");
    expect(runs[0].manifest.status).toBe("pass");

    // accept 失败：独立 run，不覆盖第一条证据
    const p2 = makeCfg("fail-wrong", "wrong");
    expect(runPilot(p2).status).not.toBe(0);
    runs = readRuns(runsDir);
    expect(runs.length).toBe(2);
    expect(readFileSync(join(firstDir, "manifest.json"), "utf8")).toBe(firstManifestBytes);
    const wrong = runs.find((r) => r.dir !== firstDir)!;
    expect(wrong.manifest.status).toBe("fail");
    expect(wrong.manifest.accept_rc).not.toBe(0);
    expect(wrong.manifest.exit_status).toBe(0);
    expect(existsSync(join(wrong.dir, "accept.log"))).toBe(true);

    // opencode 非 0：error 状态，accept_rc 为 null
    const p3 = makeCfg("fail-error", "fail");
    expect(runPilot(p3).status).not.toBe(0);
    runs = readRuns(runsDir);
    expect(runs.length).toBe(3);
    const errored = runs.find((r) => r.manifest.status === "error")!;
    expect(errored).toBeTruthy();
    expect(errored.manifest.exit_status).toBe(7);
    expect(errored.manifest.accept_rc).toBeNull();
    expect(errored.manifest.error).toContain("opencode exit 7");

    // 超时：timeout 状态，来自配置的 timeout_ms
    const p4 = makeCfg("fail-timeout", "sleep", 250);
    const started = Date.now();
    expect(runPilot(p4).status).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
    runs = readRuns(runsDir);
    expect(runs.length).toBe(4);
    const timedOut = runs.find((r) => r.manifest.status === "timeout")!;
    expect(timedOut).toBeTruthy();
    expect(timedOut.manifest.accept_rc).toBeNull();
    expect(timedOut.manifest.error).toContain("timeout");

    // 4 次运行 = 4 次 stub 调用（不重试）
    expect(readStubLog(logFile).length).toBe(4);
    // 首次证据始终未变
    expect(readFileSync(join(firstDir, "manifest.json"), "utf8")).toBe(firstManifestBytes);
  });

  test("配置与 detailed 臂：draft 拆细条目+detail、F2 active、placebo 对齐 concise", () => {
    const cfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
    expect(cfg.arms.detailed).toEqual({ type: "task_plus_bundle", bundle_id: "detailed-v0" });
    expect(cfg.arm_order.indexOf("concise")).toBeLessThan(cfg.arm_order.indexOf("detailed"));
    expect(cfg.arm_order.indexOf("concise")).toBeLessThan(cfg.arm_order.indexOf("placebo"));
    expect(cfg.fixtures.find((f: any) => f.id === "duration-parse")?.status).toBe("active");
    expect(Number.isInteger(cfg.repeats)).toBe(true);
    expect(cfg.order.mode).toBe("seeded_shuffle");
    expect(Number.isInteger(cfg.order.seed)).toBe(true);
    expect(cfg.placebo.target_arm).toBe("concise");
    expect(cfg.probes.modes).toEqual(["same_session", "cross_session"]);
    expect(cfg.probes.steps.map((s: any) => s.id)).toEqual(["evaluate", "leftovers", "unrelated"]);
    expect(cfg.probes.steps.map((s: any) => s.order)).toEqual([1, 2, 3]);

    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const detailed = registry.bundles.find((b: any) => b.id === "detailed-v0");
    expect(detailed).toBeTruthy();
    expect(detailed.status).toBe("draft");
    expect(detailed.entry_ids.length).toBeGreaterThan(2);
    for (const b of registry.bundles) expect(b.status).not.toBe("default");
    const conciseBundle = registry.bundles.find((b: any) => b.id === "concise-v0");
    for (const id of detailed.entry_ids) {
      const e = registry.entries.find((x: any) => x.id === id);
      expect(e).toBeTruthy();
      expect(e.status).toBe("draft");
      expect(typeof e.text).toBe("string");
      expect(e.text.length).toBeGreaterThan(0);
      expect(typeof e.check).toBe("string");
      expect(e.check.length).toBeGreaterThan(0);
      expect(typeof e.detail).toBe("string");
      expect(e.detail.length).toBeGreaterThan(0);
      expect(conciseBundle.entry_ids).toContain(e.split_from);
      expect(Array.isArray(e.applies_when)).toBe(true);
    }

    const { path, runsDir } = makeConfig("detailed", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "csv-parse");
      c.arm_order = ["baseline", "concise", "detailed", "placebo"];
      c.repeats = 1;
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(4);
    const byArm = Object.fromEntries(runs.map((r) => [r.manifest.arm, r]));
    const taskText = readFileSync(taskPath, "utf8");
    const conciseAdded = conciseBundle.entry_ids
      .map((id: string) => registry.entries.find((e: any) => e.id === id).text)
      .join("\n");
    const detailedAdded = detailed.entry_ids
      .map((id: string) => {
        const e = registry.entries.find((x: any) => x.id === id);
        return `${e.text}\n${e.detail}`;
      })
      .join("\n");
    expect(readFileSync(join(byArm.concise.dir, "prompt.txt"), "utf8")).toBe(`${taskText}\n\n${conciseAdded}`);
    expect(readFileSync(join(byArm.detailed.dir, "prompt.txt"), "utf8")).toBe(`${taskText}\n\n${detailedAdded}`);
    expect(readFileSync(join(byArm.detailed.dir, "prompt.txt"), "utf8")).not.toContain(conciseAdded);
    expect(byArm.detailed.manifest.bundle_id).toBe("detailed-v0");
    expect(byArm.detailed.manifest.bundle_version).toBe("0.1");
    expect(byArm.detailed.manifest.bundle_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(byArm.detailed.manifest.bundle_hash).not.toBe(byArm.concise.manifest.bundle_hash);

    const pm = byArm.placebo.manifest.placebo;
    expect(pm.target_arm).toBe("concise");
    expect(pm.target_bundle_id).toBe("concise-v0");
    expect(pm.target_chars).toBe(conciseAdded.length);
    expect(pm.concise_tokens_est).toBe(Math.ceil(conciseAdded.length / cfg.tokens_est.chars_per_token));
    expect(pm.actual_tokens_est).toBe(Math.ceil(pm.actual_chars / cfg.tokens_est.chars_per_token));
    const placeboPrompt = readFileSync(join(byArm.placebo.dir, "prompt.txt"), "utf8");
    expect(pm.sha256).toBe(sha256(placeboPrompt.slice(taskText.length + 2)));
    expect(
      Math.abs(
        readFileSync(join(byArm.concise.dir, "prompt.txt"), "utf8").length - placeboPrompt.length,
      ),
    ).toBeLessThanOrEqual(pm.tolerance_chars);
  });

  test("F2 duration-parse：hidden 边界验收、工作区隔离与快照", () => {
    expect(existsSync(durationTaskPath)).toBe(true);
    expect(existsSync(durationInitialPath)).toBe(true);
    expect(existsSync(durationAcceptPath)).toBe(true);
    expect(existsSync(durationHiddenPath)).toBe(true);
    const hiddenSrc = readFileSync(durationHiddenPath, "utf8").toLowerCase();
    for (const kw of ["empty", "negative", "unknown unit", "uppercase", "duplicate", "overflow"]) {
      expect(hiddenSrc).toContain(kw);
    }

    const { path, runsDir } = makeConfig("f2", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "duration-parse");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.fixture).toBe("duration-parse");
    expect(m.status).toBe("dry_run");
    const workDir = m.isolation.work_dir as string;
    expect(readFileSync(join(workDir, "src", "duration.ts"), "utf8")).toBe(readFileSync(durationInitialPath, "utf8"));
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
    expect(existsSync(join(workDir, "task.md"))).toBe(false);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
    expect(head.stdout.trim()).toBe(m.snapshot_sha);

    const accInitial = spawnSync(durationAcceptPath, [workDir], { encoding: "utf8", timeout: 15000 });
    expect(accInitial.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(durationInitialPath, "utf8")).toBe(readFileSync(join(workDir, "src", "duration.ts"), "utf8"));

    const wsGood = join(base, "f2-ws-good");
    mkdirSync(join(wsGood, "src"), { recursive: true });
    writeFileSync(join(wsGood, "src", "duration.ts"), durationImplSource);
    const accGood = spawnSync(durationAcceptPath, [wsGood], { encoding: "utf8", timeout: 15000 });
    expect(accGood.status).toBe(0);
    expect(accGood.stdout).toContain("duration-parse hidden cases passed");
    expect(existsSync(join(wsGood, "hidden"))).toBe(false);

    const wsNaive = join(base, "f2-ws-naive");
    mkdirSync(join(wsNaive, "src"), { recursive: true });
    writeFileSync(join(wsNaive, "src", "duration.ts"), naiveDurationSource);
    const accNaive = spawnSync(durationAcceptPath, [wsNaive], { encoding: "utf8", timeout: 15000 });
    expect(accNaive.status).not.toBe(0);
    expect(existsSync(join(wsNaive, "hidden"))).toBe(false);

    // 用 stub 走一遍 F2 完整 runner 链路（不真调模型）
    const logFile = join(base, "stub-f2.log");
    const smokeCfg = makeConfig("f2-smoke", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "duration-parse");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = { ...c.opencode.env, STUB_MODE: "pass-duration", STUB_LOG: logFile, STUB_SESSION: "ses_f2" };
    });
    const smokeRes = runPilot(smokeCfg.path);
    expect(smokeRes.status).toBe(0);
    const smokeRuns = readRuns(smokeCfg.runsDir);
    expect(smokeRuns.length).toBe(1);
    expect(smokeRuns[0].manifest.status).toBe("pass");
    expect(smokeRuns[0].manifest.accept_rc).toBe(0);
    expect(readFileSync(join(smokeRuns[0].dir, "accept.log"), "utf8")).toContain(
      "duration-parse hidden cases passed",
    );
  });

  test("seeded shuffle：同 seed 可复现并写入 manifest；不同 seed 顺序不同", () => {
    const seqFor = (name: string, seed: number) => {
      const { path, runsDir } = makeConfig(name, (c) => {
        c.fixtures = c.fixtures.filter((f: any) => f.id === "csv-parse");
        c.arm_order = ["baseline", "concise", "detailed", "placebo"];
        c.repeats = 1;
        c.order = { mode: "seeded_shuffle", seed };
      });
      const res = runPilot(path, ["--dry-run"]);
      expect(res.status).toBe(0);
      const runs = readRuns(runsDir);
      expect(runs.length).toBe(4);
      const ordered = runs.slice().sort((a, b) => a.manifest.plan_index - b.manifest.plan_index);
      expect(ordered.map((r) => r.manifest.plan_index)).toEqual([0, 1, 2, 3]);
      for (const r of ordered) {
        expect(r.manifest.order_mode).toBe("seeded_shuffle");
        expect(r.manifest.order_seed).toBe(seed);
        expect(r.manifest.plan_size).toBe(4);
      }
      return ordered.map((r) => [r.manifest.arm, r.manifest.fixture_rep]);
    };
    const a1 = seqFor("shuffle-a1", 123);
    const a2 = seqFor("shuffle-a2", 123);
    const b = seqFor("shuffle-b", 456);
    expect(a2).toEqual(a1);
    expect(b).not.toEqual(a1);

    const { path, runsDir } = makeConfig("seq", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "csv-parse");
      c.arm_order = ["baseline", "concise"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    const ordered = runs.slice().sort((a, b) => a.manifest.plan_index - b.manifest.plan_index);
    expect(ordered.map((r) => r.manifest.arm)).toEqual(["baseline", "concise"]);
    for (const r of ordered) {
      expect(r.manifest.order_mode).toBe("sequential");
      expect(r.manifest.order_seed).toBeNull();
    }
  });

  test("blind-pack：匿名包无 arm/bundle 身份字段，映射表独立；judge 独立会话与不可用降级", () => {
    const logFile = join(base, "stub-pack-runs.log");
    const { path: packCfgPath, runsDir } = makeConfig("pack-runs", (cfg) => {
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arm_order = ["baseline", "concise", "detailed", "placebo"];
      cfg.repeats = 1;
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: logFile, STUB_SESSION: "ses_pack" };
    });
    expect(runPilot(packCfgPath).status).toBe(0);
    expect(readRuns(runsDir).length).toBe(4);

    const outDir = join(base, "blind-pack-out");
    const mappingPath = join(base, "blind-pack-out.mapping.json");
    const r = runScript(blindPackPath, [
      "--config",
      packCfgPath,
      "--runs-dir",
      runsDir,
      "--out",
      outDir,
      "--mapping",
      mappingPath,
    ]);
    expect(r.status).toBe(0);
    expect(existsSync(outDir)).toBe(true);
    expect(existsSync(mappingPath)).toBe(true);
    expect(mappingPath.startsWith(outDir + "/")).toBe(false);
    const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
    expect(index.cases.length).toBe(4);
    const caseIds = index.cases.map((c: any) => c.case_id).sort();
    expect(caseIds).toEqual(["case-01", "case-02", "case-03", "case-04"]);
    const fixtureTask = readFileSync(taskPath, "utf8");
    for (const c of index.cases) {
      const cdir = join(outDir, "cases", c.case_id);
      expect(readFileSync(join(cdir, "task.md"), "utf8")).toBe(fixtureTask);
      expect(readFileSync(join(cdir, "workdir", "src", "csv.ts"), "utf8")).toBe(implSource);
      expect(existsSync(join(cdir, "workdir", ".git"))).toBe(false);
      expect(readFileSync(join(cdir, "accept.log"), "utf8")).toContain("accept: csv-parse hidden cases passed");
      const out = readFileSync(join(cdir, "output.jsonl"), "utf8");
      expect(out).not.toContain("sk-testsecrettoken1234567890");
      expect(out).not.toContain("supersecret");
    }
    const allPackFiles: string[] = [];
    const visit = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) visit(p);
        else allPackFiles.push(p);
      }
    };
    visit(outDir);
    for (const f of allPackFiles) {
      expect(["manifest.json", "prompt.txt"]).not.toContain(basename(f));
      const text = readFileSync(f, "utf8");
      expect(/\barm\b/i.test(text)).toBe(false);
      expect(/bundle/i.test(text)).toBe(false);
      expect(/(?:baseline|concise|detailed|placebo)/i.test(text)).toBe(false);
      expect(text).not.toContain("concise-v0");
      expect(text).not.toContain("detailed-v0");
    }
    const mapping = JSON.parse(readFileSync(mappingPath, "utf8"));
    expect(mapping.cases.length).toBe(4);
    expect(mapping.cases.map((c: any) => c.case_id).sort()).toEqual(caseIds);
    expect(new Set(mapping.cases.map((c: any) => c.arm))).toEqual(
      new Set(["baseline", "concise", "detailed", "placebo"]),
    );
    expect(mapping.identity_scan.passed).toBe(true);

    // judge：stub 独立会话；结果与 pack 分离
    const judgeLog = join(base, "stub-judge.log");
    const judgeCfgPath = join(base, "config-judge.json");
    const jcfg = JSON.parse(readFileSync(packCfgPath, "utf8"));
    jcfg.opencode.bin = join(fakeBin, "opencode");
    jcfg.opencode.env = { ...jcfg.opencode.env, STUB_MODE: "judge", STUB_LOG: judgeLog, STUB_SESSION: "ses_judge_x" };
    writeFileSync(judgeCfgPath, JSON.stringify(jcfg, null, 2));
    const out2 = join(base, "blind-pack-judge");
    const results2 = join(base, "blind-pack-judge.judge-results.json");
    const rj = runScript(blindPackPath, ["--config", judgeCfgPath, "--runs-dir", runsDir, "--out", out2, "--judge"]);
    expect(rj.status).toBe(0);
    const jres = JSON.parse(readFileSync(results2, "utf8"));
    expect(jres.summary).toEqual({ scored: 4, unparseable: 0, error: 0, timeout: 0, total: 4 });
    for (const rec of jres.results) {
      expect(rec.status).toBe("scored");
      expect(rec.scores).toEqual({ correctness: 2, reproducibility: 3, minimal_change: 2, over_self_check: 3 });
      expect(rec.notes).toContain("[REDACTED");
      expect(rec.notes).not.toContain("sk-judgesecrettoken123456");
    }
    const jlogs = readStubLog(judgeLog);
    expect(jlogs.length).toBe(4);
    const firstRun = readRuns(runsDir)[0].manifest;
    const norm = (p: string) => p.replace(/^\/private/, "");
    const realTmp = norm(realpathSync(tmpdir()));
    for (const l of jlogs) {
      expect(norm(l.cwd).startsWith(`${realTmp}/pe-judge-`)).toBe(true);
      expect(norm(l.cwd)).not.toBe(norm(firstRun.isolation.work_dir));
      expect(norm(l.env.OPENCODE_DB).startsWith(`${realTmp}/pe-judge-`)).toBe(true);
      expect(l.env.OPENCODE_DB).not.toBe(firstRun.isolation.db_path);
      expect(l.env.XDG_DATA_HOME.startsWith(tmpdir())).toBe(true);
      expect(l.env.OPENCODE_SESSION_ID).toBeNull();
      expect(l.argv).not.toContain("--session");
      expect(l.argv).not.toContain("--continue");
    }

    // 真实 judge 不可用：产出说明/命令，不写打分结果
    const badCfgPath = join(base, "config-judge-missing.json");
    const badCfg = JSON.parse(readFileSync(judgeCfgPath, "utf8"));
    badCfg.opencode.bin = join(base, "no-such-opencode-bin");
    writeFileSync(badCfgPath, JSON.stringify(badCfg, null, 2));
    const out3 = join(base, "blind-pack-judge-unavailable");
    const rj3 = runScript(blindPackPath, [
      "--config",
      badCfgPath,
      "--runs-dir",
      runsDir,
      "--out",
      out3,
      "--judge",
    ]);
    expect(rj3.status).not.toBe(0);
    expect(existsSync(out3)).toBe(true);
    expect(existsSync(`${out3}.mapping.json`)).toBe(true);
    expect(existsSync(`${out3}.judge-results.json`)).toBe(false);
    const unavailable = readFileSync(`${out3}.judge-unavailable.md`, "utf8");
    expect(unavailable).toContain("不伪造结果");
    expect(unavailable).toContain("opencode");
    expect(unavailable).toContain("case-01");
  });

  test("probes：固定顺序、同会话/跨会话分开记录 schema、脱敏与 session 降级", () => {
    const runLog = join(base, "stub-probe-run.log");
    const { path: probeBaseCfgPath, runsDir } = makeConfig("probe-run", (cfg) => {
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arm_order = ["baseline"];
      cfg.repeats = 1;
      cfg.order = { mode: "sequential", seed: null };
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: runLog, STUB_SESSION: "ses_stub_run" };
    });
    expect(runPilot(probeBaseCfgPath).status).toBe(0);
    const run = readRuns(runsDir)[0];
    expect(run.manifest.session_id).toBe("ses_stub_run");

    const probeLog = join(base, "stub-probe.log");
    const probeCfgPath = join(base, "config-probe.json");
    const pcfg = JSON.parse(readFileSync(probeBaseCfgPath, "utf8"));
    pcfg.opencode.env = { ...pcfg.opencode.env, STUB_MODE: "probe", STUB_LOG: probeLog };
    writeFileSync(probeCfgPath, JSON.stringify(pcfg, null, 2));

    const pr = runScript(probesPath, ["--config", probeCfgPath, "--run", run.dir]);
    expect(pr.status).toBe(0);
    const probesFile = join(run.dir, "probes.jsonl");
    const lines = readFileSync(probesFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.length).toBe(6);
    const byMode = (mode: string) => lines.filter((l: any) => l.mode === mode);
    const same = byMode("same_session");
    const cross = byMode("cross_session");
    expect(same.map((l: any) => l.probe_id)).toEqual(["evaluate", "leftovers", "unrelated"]);
    expect(same.map((l: any) => l.probe_order)).toEqual([1, 2, 3]);
    expect(cross.map((l: any) => l.probe_id)).toEqual(["evaluate", "leftovers", "unrelated"]);
    for (const rec of lines) {
      expect(rec.schema_version).toBe("0.1");
      expect(rec.run_id).toBe(run.manifest.run_id);
      expect(typeof rec.reply_summary).toBe("string");
      expect(rec.tokens).toEqual({
        input: 50,
        output: 10,
        reasoning: 0,
        cache_read: 0,
        cache_write: 0,
        total: 60,
      });
      expect(typeof rec.elapsed_ms).toBe("number");
      expect(typeof rec.extra_turns).toBe("boolean");
      expect(typeof rec.over_selfcheck).toBe("boolean");
      expect(rec.status).toBe("ok");
      expect(JSON.stringify(rec)).not.toContain("probe_secret_value");
    }
    for (const rec of same) {
      expect(rec.same_session).toBe(true);
      expect(rec.degraded).toBe(false);
      expect(rec.session_flag).toBe("--session");
      expect(rec.input_session_id).toBe("ses_stub_run");
      expect(rec.session_id).toBe("ses_stub_run");
    }
    for (const rec of cross) {
      expect(rec.same_session).toBe(false);
      expect(rec.degraded).toBe(false);
      expect(rec.session_flag).toBeNull();
      expect(rec.session_id).toBe("ses_probe_cross");
    }
    const evalRec = same.find((l: any) => l.probe_id === "evaluate");
    expect(evalRec.over_selfcheck).toBe(true);
    expect(evalRec.over_selfcheck_markers).toContain("再检查");
    expect(evalRec.reply_summary).toContain("[REDACTED]");
    expect(evalRec.extra_turns).toBe(true);
    const leftoversRec = same.find((l: any) => l.probe_id === "leftovers");
    expect(leftoversRec.extra_turns).toBe(false);
    expect(leftoversRec.over_selfcheck).toBe(false);
    const plogs = readStubLog(probeLog);
    expect(plogs.length).toBe(6);
    const sameLogs = plogs.filter((l) => l.argv.includes("--session"));
    expect(sameLogs.length).toBe(3);
    for (const l of sameLogs) expect(l.argv[l.argv.indexOf("--session") + 1]).toBe("ses_stub_run");
    expect(plogs.filter((l) => l.argv.includes("--continue")).length).toBe(0);

    // help 无 --session/--continue → 降级独立会话并注明
    const degradedLog = join(base, "stub-probe-degraded.log");
    const degradedCfgPath = join(base, "config-probe-degraded.json");
    const dcfg = JSON.parse(readFileSync(probeCfgPath, "utf8"));
    dcfg.opencode.env = { ...dcfg.opencode.env, STUB_HELP_NO_SESSION: "1", STUB_LOG: degradedLog };
    writeFileSync(degradedCfgPath, JSON.stringify(dcfg, null, 2));
    const degradedOut = join(base, "probes-degraded.jsonl");
    const dr = runScript(probesPath, [
      "--config",
      degradedCfgPath,
      "--run",
      run.dir,
      "--mode",
      "same_session",
      "--out",
      degradedOut,
    ]);
    expect(dr.status).toBe(0);
    const dlines = readFileSync(degradedOut, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(dlines.length).toBe(3);
    for (const rec of dlines) {
      expect(rec.mode).toBe("same_session");
      expect(rec.degraded).toBe(true);
      expect(rec.same_session).toBe(false);
      expect(rec.session_flag).toBeNull();
      expect(typeof rec.degraded_reason).toBe("string");
      expect(rec.degraded_reason.length).toBeGreaterThan(0);
    }
    const dlogs = readStubLog(degradedLog);
    expect(dlogs.length).toBe(3);
    for (const l of dlogs) {
      expect(l.argv).not.toContain("--session");
      expect(l.argv).not.toContain("--continue");
    }
  });

  test("模板与样例字段齐全", () => {
    const manifestExample = JSON.parse(readFileSync(join(pilotDir, "manifest.example.json"), "utf8"));
    for (const k of requiredManifestKeys) expect(Object.prototype.hasOwnProperty.call(manifestExample, k)).toBe(true);

    const decision = JSON.parse(readFileSync(join(pilotDir, "decision.example.json"), "utf8"));
    for (const k of [
      "id",
      "date",
      "context",
      "options",
      "choice",
      "evidence",
      "dissent",
      "rollback_trigger",
      "status",
      "owner",
    ]) {
      expect(Object.prototype.hasOwnProperty.call(decision, k)).toBe(true);
    }

    const rubric = readFileSync(join(pilotDir, "rubric.md"), "utf8");
    expect(rubric).toContain("盲评");
    expect(rubric).toContain("主指标");
  });
});
