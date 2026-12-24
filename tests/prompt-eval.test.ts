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
    'if (mode === "wrong") { writeFileSync(join(cwd, "src/csv.ts"), "export function parseCsvRow() { return []; }\\n"); }',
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
    const { path, cfg, runsDir } = makeConfig("dry");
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
