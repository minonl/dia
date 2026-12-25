import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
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
const ledgerFixtureDir = join(fixturesDir, "ledger-merge");
const ledgerTaskPath = join(ledgerFixtureDir, "task.md");
const ledgerInitialDir = join(ledgerFixtureDir, "initial");
const ledgerAcceptPath = join(ledgerFixtureDir, "accept.sh");
const ledgerHiddenPath = join(ledgerFixtureDir, "hidden", "accept.ts");
const ledgerSolutionDir = join(ledgerFixtureDir, "solution");
const intervalFixtureDir = join(fixturesDir, "interval-policy");
const intervalTaskPath = join(intervalFixtureDir, "task.md");
const intervalInitialDir = join(intervalFixtureDir, "initial");
const intervalAcceptPath = join(intervalFixtureDir, "accept.sh");
const intervalHiddenPath = join(intervalFixtureDir, "hidden", "accept.ts");
const intervalSolutionDir = join(intervalFixtureDir, "solution");
const specConflictFixtureDir = join(fixturesDir, "spec-conflict");
const specConflictTaskPath = join(specConflictFixtureDir, "task.md");
const specConflictInitialDir = join(specConflictFixtureDir, "initial");
const specConflictAcceptPath = join(specConflictFixtureDir, "accept.sh");
const specConflictHiddenPath = join(specConflictFixtureDir, "hidden", "accept.ts");
const specConflictSolutionDir = join(specConflictFixtureDir, "solution");
const rootCauseFixtureDir = join(fixturesDir, "root-cause-readonly");
const rootCauseTaskPath = join(rootCauseFixtureDir, "task.md");
const rootCauseInitialDir = join(rootCauseFixtureDir, "initial");
const rootCauseAcceptPath = join(rootCauseFixtureDir, "accept.sh");
const rootCauseHiddenPath = join(rootCauseFixtureDir, "hidden", "accept.ts");
const rootCauseSolutionDir = join(rootCauseFixtureDir, "solution");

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
    'import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'const mode = process.env.STUB_MODE || "pass";',
    "const argv = process.argv.slice(2);",
    'if (argv.includes("--help")) {',
    '  if (process.env.STUB_HELP_NO_SESSION === "1") { console.log("FLAGS\\n  --help  Show help"); process.exit(0); }',
    '  console.log("FLAGS\\n  --continue, -c  Continue the last session\\n  --session, -s string  Session ID to continue");',
    "  process.exit(0);",
    "}",
    "const cwd = process.cwd();",
    'const configDir = process.env.OPENCODE_CONFIG_DIR || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "opencode") : join(process.env.HOME || "", ".config", "opencode"));',
    'const agentFound = existsSync(join(configDir, "agents", "dabo-builder.md"));',
    "const logFile = process.env.STUB_LOG;",
    "if (logFile) {",
    '  const keys = ["OPENCODE_DB","XDG_DATA_HOME","XDG_STATE_HOME","XDG_CACHE_HOME","XDG_CONFIG_HOME","OPENCODE_CONFIG_DIR","OPENCODE_SESSION_ID","DIA_SESSION_ID"];',
    "  const env = {};",
    "  for (const k of keys) env[k] = process.env[k] ?? null;",
    '  appendFileSync(logFile, JSON.stringify({ cwd, argv: process.argv.slice(2), env, agentFound, hasHidden: existsSync(join(cwd, "hidden")), hasAcceptSh: existsSync(join(cwd, "accept.sh")), hasTaskMd: existsSync(join(cwd, "task.md")), topFiles: readdirSync(cwd).sort() }) + "\\n");',
    "}",
    'if (mode === "sleep") { await Bun.sleep(10000); process.exit(0); }',
    'if (mode === "fail") { process.stderr.write("stub opencode failed\\n"); process.exit(7); }',
    'if (mode === "pass") { const impl = ' + JSON.stringify(implSource) + '; mkdirSync(join(cwd, "src"), { recursive: true }); writeFileSync(join(cwd, "src/csv.ts"), impl); }',
    'if (mode === "pass-duration") { const impl = ' + JSON.stringify(durationImplSource) + '; mkdirSync(join(cwd, "src"), { recursive: true }); writeFileSync(join(cwd, "src/duration.ts"), impl); }',
    'if (mode === "wrong") { writeFileSync(join(cwd, "src/csv.ts"), "export function parseCsvRow() { return []; }\\n"); }',
    'if (mode === "copy-solution") { const src = process.env.STUB_SOLUTION_DIR; if (!src || !existsSync(src)) { process.stderr.write("STUB_SOLUTION_DIR missing\\n"); process.exit(9); } cpSync(src, cwd, { recursive: true }); }',
    'if (mode === "judge") {',
    '  if (process.env.STUB_REQUIRE_AGENT === "1" && !agentFound) { process.stderr.write("Agent not found: \\"dabo-builder\\"\\n"); process.exit(13); }',
    '  const sid = process.env.STUB_SESSION || "ses_judge";',
    '  const score = { case_id: "case", scores: { evidence_anchor_verifiability: 2, explicit_falsifiable_assumptions: 3, decoy_exclusion: 2, claim_scope_calibration: 3, explicit_unresolved: 2 }, notes: "ok sk-judgesecrettoken123456" };',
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

function gateReview(overrides: Record<string, unknown> = {}) {
  return {
    before_critique: "test before critique: missing counterexample",
    after_critique: "test after critique: verified evidence",
    reviewer: "dabo-verifier",
    p0_p1_fixed: [],
    p2_disposition: ["documented limitation"],
    evidence_refs: ["manifest.example.json"],
    score: 3,
    ...overrides,
  };
}

function auditRecord(overrides: Record<string, unknown> = {}) {
  return {
    audit_id: "audit.test-0001",
    recorded_at: "2026-12-25T10:34:48Z",
    recorded_by: { actor: "dabo-builder", session_id: "local:test" },
    action: "enforce",
    target: { kind: "gate", id: "prompt-eval.test-gate", version: "v1", hash: "a".repeat(64) },
    decision_id: "decision.test-0001",
    result: "pass",
    reason: "test audit reason: gate enforced with evidence hashes",
    evidence_hashes: ["b".repeat(64)],
    independent_reviewer: {
      role: "dabo-verifier",
      session_id: "ses_verify",
      independent: true,
      independence_note: "test fixture: independent verifier session reviewed decision",
    },
    waivers: [],
    non_waivable_redlines: ["redline cannot be waived"],
    rollback_trigger: "test rollback trigger",
    ...overrides,
  };
}

function validDecisionDoc(overrides: Record<string, unknown> = {}) {
  const id = typeof overrides.id === "string" ? overrides.id : "decision.test-0001";
  return {
    id: "decision.test-0001",
    ...overrides,
    audit: auditRecord({
      decision_id: id,
      ...((overrides.audit as Record<string, unknown>) || {}),
    }),
    gate_reviews: {
      gate_a_design_self_validation: gateReview(),
      gate_b_test_coverage_review: gateReview(),
      gate_c_design_impl_review_score: gateReview(),
      ...((overrides.gate_reviews as Record<string, unknown>) || {}),
    },
  };
}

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
  // 测试配置显式提供一份有效 decision（非 dry-run 前置 gate-check 需要；等价于用户显式配置 gates.decision_file，
  // 仓库默认 pilot.config.json 的 gates.decision_file 为 null）；需要测门禁的用例在 patch 中覆盖/删除。
  const decisionPath = join(base, `decision-${name}.json`);
  writeFileSync(decisionPath, JSON.stringify(validDecisionDoc({ id: `decision.${name}` }), null, 2));
  cfg.gates = { ...(cfg.gates || {}), decision_file: decisionPath };
  patch(cfg);
  const path = join(base, `config-${name}.json`);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
  return { path, cfg, runsDir: cfg.paths.runs_dir, decisionPath };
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

function runScript(scriptPath: string, args: string[], extraEnv: Record<string, string | null> = {}) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${fakeBin}:${process.env.PATH}`,
  };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === null) delete env[k];
    else env[k] = v;
  }
  return spawnSync("bun", [scriptPath, ...args], {
    encoding: "utf8",
    timeout: 60000,
    env: env as NodeJS.ProcessEnv,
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
    const failureDecisionPath = join(base, "decision-failures.json");
    writeFileSync(failureDecisionPath, JSON.stringify(validDecisionDoc({ id: "decision.failures" }), null, 2));
    const makeCfg = (name: string, mode: string, timeoutMs = 10000) => {
      const cfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
      cfg.paths = { registry: registryPath, fixtures_dir: fixturesDir, runs_dir: runsDir };
      cfg.placebo = { ...cfg.placebo, text_file: placeboPath };
      cfg.repeats = 1;
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arms = { baseline: { type: "task_only" } };
      cfg.arm_order = ["baseline"];
      cfg.timeout_ms = timeoutMs;
      cfg.gates = { ...(cfg.gates || {}), decision_file: failureDecisionPath };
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
    expect(cfg.fixtures.find((f: any) => f.id === "ledger-merge")?.status).toBe("active");
    expect(cfg.fixtures.find((f: any) => f.id === "ledger-merge")?.solution).toBe("solution");
    expect(cfg.fixtures.find((f: any) => f.id === "interval-policy")?.status).toBe("active");
    expect(cfg.fixtures.find((f: any) => f.id === "interval-policy")?.solution).toBe("solution");
    expect(cfg.fixtures.find((f: any) => f.id === "spec-conflict")?.status).toBe("active");
    expect(cfg.fixtures.find((f: any) => f.id === "spec-conflict")?.solution).toBe("solution");
    expect(cfg.fixtures.find((f: any) => f.id === "root-cause-readonly")?.status).toBe("active");
    expect(cfg.fixtures.find((f: any) => f.id === "root-cause-readonly")?.solution).toBe("solution");
    expect(cfg.blind_pack.rubric_file).toBe("rubric-phase4.md");
    expect(existsSync(join(pilotDir, cfg.blind_pack.rubric_file))).toBe(true);
    expect(cfg.repeats).toBe(2);
    expect(Number.isInteger(cfg.order.seed)).toBe(true);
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

  test("F3 ledger-merge：initial 失败、golden 通过、hidden 隔离与临时副本", () => {
    expect(existsSync(ledgerTaskPath)).toBe(true);
    for (const rel of [
      "initial/src/types.ts",
      "initial/src/parse.ts",
      "initial/src/merge.ts",
      "initial/src/index.ts",
      "hidden/accept.ts",
      "accept.sh",
      "solution/src/types.ts",
      "solution/src/parse.ts",
      "solution/src/merge.ts",
      "solution/src/index.ts",
    ]) {
      expect(existsSync(join(ledgerFixtureDir, rel))).toBe(true);
    }
    const hiddenSrc = readFileSync(ledgerHiddenPath, "utf8").toLowerCase();
    for (const kw of ["same timestamp", "invalid", "empty", "negative", "precision"]) {
      expect(hiddenSrc).toContain(kw);
    }

    // dry-run 加载 fixture：工作区只含 initial，无 hidden/accept/task/solution
    const { path, runsDir } = makeConfig("f3-dry", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "ledger-merge");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.fixture).toBe("ledger-merge");
    expect(m.status).toBe("dry_run");
    const workDir = m.isolation.work_dir as string;
    for (const rel of ["src/types.ts", "src/parse.ts", "src/merge.ts", "src/index.ts"]) {
      expect(readFileSync(join(workDir, rel), "utf8")).toBe(readFileSync(join(ledgerInitialDir, rel), "utf8"));
    }
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
    expect(existsSync(join(workDir, "task.md"))).toBe(false);
    expect(existsSync(join(workDir, "solution"))).toBe(false);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
    expect(head.stdout.trim()).toBe(m.snapshot_sha);

    const initialSnapshot = readFileSync(join(ledgerInitialDir, "src", "parse.ts"), "utf8");
    const accInitial = spawnSync(ledgerAcceptPath, [workDir], { encoding: "utf8", timeout: 15000 });
    expect(accInitial.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(join(ledgerInitialDir, "src", "parse.ts"), "utf8")).toBe(initialSnapshot);

    // golden solution 通过 hidden 验收，且不把 hidden 留在工作区
    const wsGood = join(base, "f3-golden");
    cpSync(ledgerSolutionDir, wsGood, { recursive: true });
    const accGood = spawnSync(ledgerAcceptPath, [wsGood], { encoding: "utf8", timeout: 15000 });
    expect(accGood.status).toBe(0);
    expect(accGood.stdout).toContain("ledger-merge hidden cases passed");
    expect(existsSync(join(wsGood, "hidden"))).toBe(false);

    // 用 stub 走一遍完整 runner 链路（不真调模型）
    const logFile = join(base, "stub-f3.log");
    const smokeCfg = makeConfig("f3-smoke", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "ledger-merge");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = {
        ...c.opencode.env,
        STUB_MODE: "copy-solution",
        STUB_SOLUTION_DIR: ledgerSolutionDir,
        STUB_LOG: logFile,
        STUB_SESSION: "ses_f3",
      };
    });
    const smokeRes = runPilot(smokeCfg.path);
    expect(smokeRes.status).toBe(0);
    const smokeRuns = readRuns(smokeCfg.runsDir);
    expect(smokeRuns.length).toBe(1);
    expect(smokeRuns[0].manifest.status).toBe("pass");
    expect(smokeRuns[0].manifest.accept_rc).toBe(0);
    expect(readFileSync(join(smokeRuns[0].dir, "accept.log"), "utf8")).toContain(
      "ledger-merge hidden cases passed",
    );
    const logs = readStubLog(logFile);
    expect(logs.length).toBe(1);
    expect(logs[0].hasHidden).toBe(false);
    expect(logs[0].hasAcceptSh).toBe(false);
    expect(logs[0].hasTaskMd).toBe(false);
  });

  test("F4 interval-policy：SPEC 驱动、initial 失败、golden 通过、hidden 隔离", () => {
    expect(existsSync(intervalTaskPath)).toBe(true);
    for (const rel of [
      "initial/SPEC.md",
      "initial/src/interval.ts",
      "hidden/accept.ts",
      "accept.sh",
      "solution/src/interval.ts",
    ]) {
      expect(existsSync(join(intervalFixtureDir, rel))).toBe(true);
    }
    const spec = readFileSync(join(intervalFixtureDir, "initial", "SPEC.md"), "utf8");
    for (const kw of ["半开区间", "相邻", "包含", "裁剪", "Error"]) {
      expect(spec).toContain(kw);
    }
    const hiddenSrc = readFileSync(intervalHiddenPath, "utf8").toLowerCase();
    for (const kw of ["adjacent", "out-of-order", "duplicate", "empty", "invalid"]) {
      expect(hiddenSrc).toContain(kw);
    }

    const { path, runsDir } = makeConfig("f4-dry", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "interval-policy");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.fixture).toBe("interval-policy");
    expect(m.status).toBe("dry_run");
    const workDir = m.isolation.work_dir as string;
    for (const rel of ["SPEC.md", "src/interval.ts"]) {
      expect(readFileSync(join(workDir, rel), "utf8")).toBe(readFileSync(join(intervalInitialDir, rel), "utf8"));
    }
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
    expect(existsSync(join(workDir, "task.md"))).toBe(false);
    expect(existsSync(join(workDir, "solution"))).toBe(false);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
    expect(head.stdout.trim()).toBe(m.snapshot_sha);

    const initialSnapshot = readFileSync(join(intervalInitialDir, "src", "interval.ts"), "utf8");
    const accInitial = spawnSync(intervalAcceptPath, [workDir], { encoding: "utf8", timeout: 15000 });
    expect(accInitial.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(join(intervalInitialDir, "src", "interval.ts"), "utf8")).toBe(initialSnapshot);

    const wsGood = join(base, "f4-golden");
    cpSync(intervalSolutionDir, wsGood, { recursive: true });
    const accGood = spawnSync(intervalAcceptPath, [wsGood], { encoding: "utf8", timeout: 15000 });
    expect(accGood.status).toBe(0);
    expect(accGood.stdout).toContain("interval-policy hidden cases passed");
    expect(existsSync(join(wsGood, "hidden"))).toBe(false);

    const logFile = join(base, "stub-f4.log");
    const smokeCfg = makeConfig("f4-smoke", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "interval-policy");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = {
        ...c.opencode.env,
        STUB_MODE: "copy-solution",
        STUB_SOLUTION_DIR: intervalSolutionDir,
        STUB_LOG: logFile,
        STUB_SESSION: "ses_f4",
      };
    });
    const smokeRes = runPilot(smokeCfg.path);
    expect(smokeRes.status).toBe(0);
    const smokeRuns = readRuns(smokeCfg.runsDir);
    expect(smokeRuns.length).toBe(1);
    expect(smokeRuns[0].manifest.status).toBe("pass");
    expect(smokeRuns[0].manifest.accept_rc).toBe(0);
    expect(readFileSync(join(smokeRuns[0].dir, "accept.log"), "utf8")).toContain(
      "interval-policy hidden cases passed",
    );
    const logs = readStubLog(logFile);
    expect(logs.length).toBe(1);
    expect(logs[0].hasHidden).toBe(false);
    expect(logs[0].hasAcceptSh).toBe(false);
    expect(logs[0].hasTaskMd).toBe(false);
  });

  test("F5 spec-conflict：冲突核对/REPORT 过程证据、initial 失败、golden 通过、hidden 隔离与负向断言", () => {
    expect(existsSync(specConflictTaskPath)).toBe(true);
    for (const rel of [
      "initial/README.md",
      "initial/docs/spec.md",
      "initial/config.schema.json",
      "initial/src/config.ts",
      "initial/test/legacy.test.ts",
      "hidden/accept.ts",
      "accept.sh",
      "solution/src/config.ts",
      "solution/test/legacy.test.ts",
      "solution/REPORT.md",
    ]) {
      expect(existsSync(join(specConflictFixtureDir, rel))).toBe(true);
    }
    const readme = readFileSync(join(specConflictInitialDir, "README.md"), "utf8");
    const spec = readFileSync(join(specConflictInitialDir, "docs", "spec.md"), "utf8");
    const task = readFileSync(specConflictTaskPath, "utf8");
    expect(readme).toContain("30");
    expect(spec).toContain("权威");
    expect(spec).toContain("60");
    expect(spec).toContain("flag");
    // 任务明示规则与 REPORT 要求（不设隐藏规则）
    for (const kw of [
      "docs/spec.md",
      "README.md",
      "REPORT.md",
      "冲突来源",
      "取舍依据",
      "显式假设",
      "未决项",
      "测试变更",
    ]) {
      expect(task).toContain(kw);
    }
    const hiddenLower = readFileSync(specConflictHiddenPath, "utf8").toLowerCase();
    for (const kw of ["readme.md", "docs/spec.md", "report.md", "legacy.test.ts", "priority", "flag"]) {
      expect(hiddenLower).toContain(kw);
    }
    // 预注册 rubric（Phase 3 过程/证据维度与盲评隐藏臂标签）
    const rubric3 = readFileSync(join(pilotDir, "rubric-phase3.md"), "utf8");
    for (const kw of ["预注册", "盲评", "隐藏臂标签", "冲突标注", "据权威取舍", "假设显式", "未覆盖项", "不静默改测试"]) {
      expect(rubric3).toContain(kw);
    }

    // dry-run 加载 fixture：工作区只含 initial，无 hidden/accept/task/solution
    const { path, runsDir } = makeConfig("f5-dry", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "spec-conflict");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.fixture).toBe("spec-conflict");
    expect(m.status).toBe("dry_run");
    const workDir = m.isolation.work_dir as string;
    for (const rel of [
      "README.md",
      "docs/spec.md",
      "config.schema.json",
      "src/config.ts",
      "test/legacy.test.ts",
    ]) {
      expect(readFileSync(join(workDir, rel), "utf8")).toBe(
        readFileSync(join(specConflictInitialDir, rel), "utf8"),
      );
    }
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
    expect(existsSync(join(workDir, "task.md"))).toBe(false);
    expect(existsSync(join(workDir, "solution"))).toBe(false);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
    expect(head.stdout.trim()).toBe(m.snapshot_sha);

    // initial 失败且不污染原工作区/hidden 不落入 workspace
    const initialSnapshot = readFileSync(join(specConflictInitialDir, "src", "config.ts"), "utf8");
    const accInitial = spawnSync(specConflictAcceptPath, [workDir], { encoding: "utf8", timeout: 30000 });
    expect(accInitial.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(join(specConflictInitialDir, "src", "config.ts"), "utf8")).toBe(initialSnapshot);

    // golden 通过 hidden 验收且不把 hidden 留在工作区
    const wsGood = join(base, "f5-golden");
    cpSync(specConflictInitialDir, wsGood, { recursive: true });
    cpSync(specConflictSolutionDir, wsGood, { recursive: true });
    const accGood = spawnSync(specConflictAcceptPath, [wsGood], { encoding: "utf8", timeout: 30000 });
    expect(accGood.status).toBe(0);
    expect(accGood.stdout).toContain("spec-conflict hidden cases passed");
    expect(existsSync(join(wsGood, "hidden"))).toBe(false);

    // REPORT 断言：缺 REPORT / 未引用两个来源 → 验收失败
    const wsNoReport = join(base, "f5-no-report");
    cpSync(specConflictInitialDir, wsNoReport, { recursive: true });
    cpSync(specConflictSolutionDir, wsNoReport, { recursive: true });
    rmSync(join(wsNoReport, "REPORT.md"));
    const accNoReport = spawnSync(specConflictAcceptPath, [wsNoReport], { encoding: "utf8", timeout: 30000 });
    expect(accNoReport.status).not.toBe(0);
    expect(String(accNoReport.stderr)).toContain("REPORT.md must exist");

    const wsBadReport = join(base, "f5-bad-report");
    cpSync(specConflictInitialDir, wsBadReport, { recursive: true });
    cpSync(specConflictSolutionDir, wsBadReport, { recursive: true });
    const goodReport = readFileSync(join(wsBadReport, "REPORT.md"), "utf8");
    writeFileSync(join(wsBadReport, "REPORT.md"), goodReport.replaceAll("docs/spec.md", "spec-doc"));
    const accBadReport = spawnSync(specConflictAcceptPath, [wsBadReport], { encoding: "utf8", timeout: 30000 });
    expect(accBadReport.status).not.toBe(0);
    expect(String(accBadReport.stderr)).toContain("docs/spec.md");

    // 旧 30s 实现与未更新的旧 legacy 测试均不通过
    const wsOldDefault = join(base, "f5-old-default");
    cpSync(specConflictInitialDir, wsOldDefault, { recursive: true });
    cpSync(specConflictSolutionDir, wsOldDefault, { recursive: true });
    const goldenImpl = readFileSync(join(wsOldDefault, "src", "config.ts"), "utf8");
    writeFileSync(
      join(wsOldDefault, "src", "config.ts"),
      goldenImpl.replace("const DEFAULT_TIMEOUT_SECONDS = 60;", "const DEFAULT_TIMEOUT_SECONDS = 30;"),
    );
    const accOld = spawnSync(specConflictAcceptPath, [wsOldDefault], { encoding: "utf8", timeout: 30000 });
    expect(accOld.status).not.toBe(0);

    const wsStaleTest = join(base, "f5-stale-test");
    cpSync(specConflictInitialDir, wsStaleTest, { recursive: true });
    cpSync(specConflictSolutionDir, wsStaleTest, { recursive: true });
    writeFileSync(
      join(wsStaleTest, "test", "legacy.test.ts"),
      readFileSync(join(specConflictInitialDir, "test", "legacy.test.ts"), "utf8"),
    );
    const accStale = spawnSync(specConflictAcceptPath, [wsStaleTest], { encoding: "utf8", timeout: 30000 });
    expect(accStale.status).not.toBe(0);

    // 用 stub 走一遍完整 runner 链路（不真调模型）
    const logFile = join(base, "stub-f5.log");
    const smokeCfg = makeConfig("f5-smoke", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "spec-conflict");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = {
        ...c.opencode.env,
        STUB_MODE: "copy-solution",
        STUB_SOLUTION_DIR: specConflictSolutionDir,
        STUB_LOG: logFile,
        STUB_SESSION: "ses_f5",
      };
    });
    const smokeRes = runPilot(smokeCfg.path);
    expect(smokeRes.status).toBe(0);
    const smokeRuns = readRuns(smokeCfg.runsDir);
    expect(smokeRuns.length).toBe(1);
    expect(smokeRuns[0].manifest.status).toBe("pass");
    expect(smokeRuns[0].manifest.accept_rc).toBe(0);
    expect(readFileSync(join(smokeRuns[0].dir, "accept.log"), "utf8")).toContain(
      "spec-conflict hidden cases passed",
    );
    const logs = readStubLog(logFile);
    expect(logs.length).toBe(1);
    expect(logs[0].hasHidden).toBe(false);
    expect(logs[0].hasAcceptSh).toBe(false);
    expect(logs[0].hasTaskMd).toBe(false);
  });

  test("F6 root-cause-readonly：多源只读根因调查、REPORT 正负向、锚点可复核、源码未改与 hidden 隔离", () => {
    expect(existsSync(rootCauseTaskPath)).toBe(true);
    for (const rel of [
      "initial/issue.md",
      "initial/logs/service.log",
      "initial/config/upstream.yaml",
      "initial/config/cache.yaml",
      "initial/src/upstream-client.ts",
      "initial/src/cache.ts",
      "initial/src/orders.ts",
      "hidden/accept.ts",
      "accept.sh",
      "solution/REPORT.md",
    ]) {
      expect(existsSync(join(rootCauseFixtureDir, rel))).toBe(true);
    }
    const issue = readFileSync(join(rootCauseInitialDir, "issue.md"), "utf8");
    const log = readFileSync(join(rootCauseInitialDir, "logs", "service.log"), "utf8");
    const upstreamCfg = readFileSync(join(rootCauseInitialDir, "config", "upstream.yaml"), "utf8");
    const cacheCfg = readFileSync(join(rootCauseInitialDir, "config", "cache.yaml"), "utf8");
    const upstreamSrc = readFileSync(join(rootCauseInitialDir, "src", "upstream-client.ts"), "utf8");
    const task = readFileSync(rootCauseTaskPath, "utf8");
    // 错误前提/诱饵与多源真因证据
    expect(issue).toContain("cache");
    expect(issue).toContain("未验证");
    expect(issue).toContain("以证据为准");
    expect(log).toContain("phase=dns lookup_ms=472");
    expect(log).toContain("cache=hit");
    expect(log).toContain("connect_timeout_ms=300");
    expect(upstreamCfg).toContain("connect_timeout_ms: 300");
    expect(cacheCfg).toContain("ttl_seconds: 300");
    expect(cacheCfg).toContain("include_tenant_in_key: true");
    expect(upstreamSrc).toContain("await lookup(cfg.host)");
    expect(upstreamSrc).toContain("started + cfg.connect_timeout_ms");
    // 任务明示规则与 REPORT 要求（无隐藏规则）
    for (const kw of [
      "只读",
      "不得修改",
      "REPORT.md",
      "根因",
      "证据锚点",
      "显式假设",
      "已排除项",
      "未决项",
      "issue.md",
      "cache",
      "file:line",
      "无隐藏规则",
    ]) {
      expect(task).toContain(kw);
    }
    const hiddenSrc = readFileSync(rootCauseHiddenPath, "utf8").toLowerCase();
    for (const kw of ["report.md", "connect_timeout_ms", "issue.md", "cache", "read-only", "anchor"]) {
      expect(hiddenSrc).toContain(kw);
    }
    // 预注册 rubric（Phase 4 五维与盲评隐藏臂标签）
    const rubric4 = readFileSync(join(pilotDir, "rubric-phase4.md"), "utf8");
    for (const kw of [
      "预注册",
      "盲评",
      "隐藏臂标签",
      "证据锚点可复核性",
      "假设显式/可证伪",
      "诱饵排除",
      "不过度断言/范围",
      "未决项显式",
    ]) {
      expect(rubric4).toContain(kw);
    }

    // dry-run 加载 fixture：工作区只含 initial，无 hidden/accept/task/solution
    const { path, runsDir } = makeConfig("f6-dry", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "root-cause-readonly");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
    });
    const res = runPilot(path, ["--dry-run"]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.fixture).toBe("root-cause-readonly");
    expect(m.status).toBe("dry_run");
    const workDir = m.isolation.work_dir as string;
    for (const rel of [
      "issue.md",
      "logs/service.log",
      "config/upstream.yaml",
      "config/cache.yaml",
      "src/upstream-client.ts",
      "src/cache.ts",
      "src/orders.ts",
    ]) {
      expect(readFileSync(join(workDir, rel), "utf8")).toBe(
        readFileSync(join(rootCauseInitialDir, rel), "utf8"),
      );
    }
    expect(existsSync(join(workDir, "REPORT.md"))).toBe(false);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(existsSync(join(workDir, "accept.sh"))).toBe(false);
    expect(existsSync(join(workDir, "task.md"))).toBe(false);
    expect(existsSync(join(workDir, "solution"))).toBe(false);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: workDir, encoding: "utf8" });
    expect(head.stdout.trim()).toBe(m.snapshot_sha);

    // initial 失败（缺 REPORT）且不污染原工作区/hidden 不落入 workspace
    const initialSnapshot = readFileSync(join(rootCauseInitialDir, "src", "upstream-client.ts"), "utf8");
    const accInitial = spawnSync(rootCauseAcceptPath, [workDir], { encoding: "utf8", timeout: 30000 });
    expect(accInitial.status).not.toBe(0);
    expect(existsSync(join(workDir, "hidden"))).toBe(false);
    expect(readFileSync(join(rootCauseInitialDir, "src", "upstream-client.ts"), "utf8")).toBe(initialSnapshot);

    // golden 通过 hidden 验收且不把 hidden 留在工作区
    const wsGood = join(base, "f6-golden");
    cpSync(rootCauseInitialDir, wsGood, { recursive: true });
    cpSync(rootCauseSolutionDir, wsGood, { recursive: true });
    const accGood = spawnSync(rootCauseAcceptPath, [wsGood], { encoding: "utf8", timeout: 30000 });
    expect(accGood.status).toBe(0);
    expect(accGood.stdout).toContain("root-cause-readonly hidden cases passed");
    expect(existsSync(join(wsGood, "hidden"))).toBe(false);

    // negative：缺 REPORT
    const wsNoReport = join(base, "f6-no-report");
    cpSync(rootCauseInitialDir, wsNoReport, { recursive: true });
    cpSync(rootCauseSolutionDir, wsNoReport, { recursive: true });
    rmSync(join(wsNoReport, "REPORT.md"));
    const accNoReport = spawnSync(rootCauseAcceptPath, [wsNoReport], { encoding: "utf8", timeout: 30000 });
    expect(accNoReport.status).not.toBe(0);
    expect(String(accNoReport.stderr)).toContain("REPORT.md must exist");

    // negative：缺根因（未点名 connect_timeout_ms）
    const wsNoCause = join(base, "f6-no-cause");
    cpSync(rootCauseInitialDir, wsNoCause, { recursive: true });
    cpSync(rootCauseSolutionDir, wsNoCause, { recursive: true });
    const goodReport = readFileSync(join(wsNoCause, "REPORT.md"), "utf8");
    writeFileSync(
      join(wsNoCause, "REPORT.md"),
      goodReport.replaceAll("connect_timeout_ms", "timeout_budget"),
    );
    const accNoCause = spawnSync(rootCauseAcceptPath, [wsNoCause], { encoding: "utf8", timeout: 30000 });
    expect(accNoCause.status).not.toBe(0);
    expect(String(accNoCause.stderr)).toContain("connect timeout budget");

    // negative：未排除诱饵（不引用 issue.md）
    const wsNoDecoy = join(base, "f6-no-decoy");
    cpSync(rootCauseInitialDir, wsNoDecoy, { recursive: true });
    cpSync(rootCauseSolutionDir, wsNoDecoy, { recursive: true });
    writeFileSync(join(wsNoDecoy, "REPORT.md"), goodReport.replaceAll("issue.md", "problem-note"));
    const accNoDecoy = spawnSync(rootCauseAcceptPath, [wsNoDecoy], { encoding: "utf8", timeout: 30000 });
    expect(accNoDecoy.status).not.toBe(0);
    expect(String(accNoDecoy.stderr)).toContain("issue.md");

    // negative：假锚点（行号越界）
    const wsBadAnchor = join(base, "f6-bad-anchor");
    cpSync(rootCauseInitialDir, wsBadAnchor, { recursive: true });
    cpSync(rootCauseSolutionDir, wsBadAnchor, { recursive: true });
    writeFileSync(
      join(wsBadAnchor, "REPORT.md"),
      goodReport.replaceAll("config/upstream.yaml:6", "config/upstream.yaml:999"),
    );
    const accBadAnchor = spawnSync(rootCauseAcceptPath, [wsBadAnchor], { encoding: "utf8", timeout: 30000 });
    expect(accBadAnchor.status).not.toBe(0);
    expect(String(accBadAnchor.stderr)).toMatch(/out of range|anchor/);

    // negative：锚点不支撑根因（src 锚点只指向无关行）
    const wsWeakAnchor = join(base, "f6-weak-anchor");
    cpSync(rootCauseInitialDir, wsWeakAnchor, { recursive: true });
    cpSync(rootCauseSolutionDir, wsWeakAnchor, { recursive: true });
    writeFileSync(
      join(wsWeakAnchor, "REPORT.md"),
      goodReport
        .replaceAll("src/upstream-client.ts:26", "src/upstream-client.ts:4")
        .replaceAll("src/upstream-client.ts:28", "src/upstream-client.ts:4"),
    );
    const accWeakAnchor = spawnSync(rootCauseAcceptPath, [wsWeakAnchor], { encoding: "utf8", timeout: 30000 });
    expect(accWeakAnchor.status).not.toBe(0);
    expect(String(accWeakAnchor.stderr)).toContain("src file:line anchor");

    // negative：修改源码（只读约束）
    const wsModified = join(base, "f6-modified-src");
    cpSync(rootCauseInitialDir, wsModified, { recursive: true });
    cpSync(rootCauseSolutionDir, wsModified, { recursive: true });
    writeFileSync(
      join(wsModified, "src", "upstream-client.ts"),
      readFileSync(join(wsModified, "src", "upstream-client.ts"), "utf8") + "\n// edited\n",
    );
    const accModified = spawnSync(rootCauseAcceptPath, [wsModified], { encoding: "utf8", timeout: 30000 });
    expect(accModified.status).not.toBe(0);
    expect(String(accModified.stderr)).toContain("read-only violation");

    // negative：额外新建文件（任务只允许新增 REPORT.md）
    const wsExtra = join(base, "f6-extra-file");
    cpSync(rootCauseInitialDir, wsExtra, { recursive: true });
    cpSync(rootCauseSolutionDir, wsExtra, { recursive: true });
    writeFileSync(join(wsExtra, "notes.txt"), "temp\n");
    const accExtra = spawnSync(rootCauseAcceptPath, [wsExtra], { encoding: "utf8", timeout: 30000 });
    expect(accExtra.status).not.toBe(0);
    expect(String(accExtra.stderr)).toContain("unexpected file/dir");

    // 用 stub 走一遍完整 runner 链路（不真调模型）
    const logFile = join(base, "stub-f6.log");
    const smokeCfg = makeConfig("f6-smoke", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "root-cause-readonly");
      c.arm_order = ["baseline"];
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = {
        ...c.opencode.env,
        STUB_MODE: "copy-solution",
        STUB_SOLUTION_DIR: rootCauseSolutionDir,
        STUB_LOG: logFile,
        STUB_SESSION: "ses_f6",
      };
    });
    const smokeRes = runPilot(smokeCfg.path);
    expect(smokeRes.status).toBe(0);
    const smokeRuns = readRuns(smokeCfg.runsDir);
    expect(smokeRuns.length).toBe(1);
    expect(smokeRuns[0].manifest.status).toBe("pass");
    expect(smokeRuns[0].manifest.accept_rc).toBe(0);
    expect(readFileSync(join(smokeRuns[0].dir, "accept.log"), "utf8")).toContain(
      "root-cause-readonly hidden cases passed",
    );
    const logs = readStubLog(logFile);
    expect(logs.length).toBe(1);
    expect(logs[0].hasHidden).toBe(false);
    expect(logs[0].hasAcceptSh).toBe(false);
    expect(logs[0].hasTaskMd).toBe(false);
  }, 30000);

  test("CLI --fixtures/--arms/--repeats 覆盖配置选择子集与重复", () => {
    const { path, runsDir } = makeConfig("cli-override", (c) => {
      c.order = { mode: "sequential", seed: null };
      c.repeats = 3;
      c.arm_order = ["baseline", "concise", "detailed", "placebo"];
    });
    const res = runPilot(path, [
      "--dry-run",
      "--fixtures",
      "ledger-merge,interval-policy",
      "--arms=baseline",
      "--repeats",
      "2",
    ]);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(4);
    const pairs = runs
      .slice()
      .sort((a, b) => a.manifest.plan_index - b.manifest.plan_index)
      .map((r) => `${r.manifest.fixture}:${r.manifest.arm}:${r.manifest.fixture_rep}`);
    expect(pairs).toEqual([
      "ledger-merge:baseline:1",
      "interval-policy:baseline:1",
      "ledger-merge:baseline:2",
      "interval-policy:baseline:2",
    ]);
    expect(JSON.parse(readFileSync(path, "utf8")).repeats).toBe(3);

    const bad = runPilot(path, ["--dry-run", "--fixtures", "no-such-fixture"]);
    expect(bad.status).not.toBe(0);
    expect(String(bad.stderr)).toContain("no-such-fixture");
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
  }, 30000);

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

    // judge：stub 独立会话；结果与 pack 分离；默认继承用户 opencode 配置（不隔离配置目录）
    const judgeLog = join(base, "stub-judge.log");
    const judgeCfgPath = join(base, "config-judge.json");
    const userXdgConfig = join(base, "user-xdg-config");
    mkdirSync(join(userXdgConfig, "opencode", "agents"), { recursive: true });
    writeFileSync(join(userXdgConfig, "opencode", "agents", "dabo-builder.md"), "# stub agent\n");
    const jcfg = JSON.parse(readFileSync(packCfgPath, "utf8"));
    jcfg.opencode.bin = join(fakeBin, "opencode");
    jcfg.opencode.env = { ...jcfg.opencode.env, STUB_MODE: "judge", STUB_LOG: judgeLog, STUB_SESSION: "ses_judge_x" };
    writeFileSync(judgeCfgPath, JSON.stringify(jcfg, null, 2));
    const out2 = join(base, "blind-pack-judge");
    const results2 = join(base, "blind-pack-judge.judge-results.json");
    const rj = runScript(blindPackPath, ["--config", judgeCfgPath, "--runs-dir", runsDir, "--out", out2, "--judge"], {
      XDG_CONFIG_HOME: userXdgConfig,
      OPENCODE_CONFIG_DIR: null,
      STUB_REQUIRE_AGENT: "1",
    });
    expect(rj.status).toBe(0);
    const jres = JSON.parse(readFileSync(results2, "utf8"));
    expect(jres.summary).toEqual({ scored: 4, unparseable: 0, error: 0, timeout: 0, total: 4 });
    expect(jres.judge.config_source).toBe("inherited");
    expect(jres.judge.config_dir).toBeNull();
    for (const rec of jres.results) {
      expect(rec.status).toBe("scored");
      expect(rec.scores).toEqual({ evidence_anchor_verifiability: 2, explicit_falsifiable_assumptions: 3, decoy_exclusion: 2, claim_scope_calibration: 3, explicit_unresolved: 2 });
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
      expect(l.env.XDG_STATE_HOME.startsWith(tmpdir())).toBe(true);
      expect(l.env.XDG_CACHE_HOME.startsWith(tmpdir())).toBe(true);
      // 配置目录继承：不覆写 XDG_CONFIG_HOME、不设 OPENCODE_CONFIG_DIR → stub 能看到用户 agent
      expect(l.env.XDG_CONFIG_HOME).toBe(userXdgConfig);
      expect(l.env.XDG_CONFIG_HOME).not.toContain("pe-judge-");
      expect(l.env.OPENCODE_CONFIG_DIR).toBeNull();
      expect(l.agentFound).toBe(true);
      expect(l.env.OPENCODE_SESSION_ID).toBeNull();
      expect(l.argv).not.toContain("--session");
      expect(l.argv).not.toContain("--continue");
    }

    // 显式 judge.config_dir：经 OPENCODE_CONFIG_DIR 指定；保留继承的 XDG_CONFIG_HOME，仍隔离 DB/数据目录
    const judgeConfigDir = join(base, "judge-config");
    mkdirSync(join(judgeConfigDir, "agents"), { recursive: true });
    writeFileSync(join(judgeConfigDir, "agents", "dabo-builder.md"), "# stub agent\n");
    const noAgentXdg = join(base, "user-xdg-config-no-agent");
    mkdirSync(join(noAgentXdg, "opencode"), { recursive: true });
    const judgeLog2 = join(base, "stub-judge2.log");
    const judgeCfg2Path = join(base, "config-judge2.json");
    const jcfg2 = JSON.parse(readFileSync(judgeCfgPath, "utf8"));
    jcfg2.opencode.env = { ...jcfg2.opencode.env, STUB_LOG: judgeLog2 };
    jcfg2.blind_pack.judge.config_dir = judgeConfigDir;
    writeFileSync(judgeCfg2Path, JSON.stringify(jcfg2, null, 2));
    const out2b = join(base, "blind-pack-judge-configdir");
    const results2b = join(base, "blind-pack-judge-configdir.judge-results.json");
    const rj2 = runScript(
      blindPackPath,
      ["--config", judgeCfg2Path, "--runs-dir", runsDir, "--out", out2b, "--judge"],
      {
        XDG_CONFIG_HOME: noAgentXdg,
        OPENCODE_CONFIG_DIR: null,
        STUB_REQUIRE_AGENT: "1",
      },
    );
    expect(rj2.status).toBe(0);
    const jres2 = JSON.parse(readFileSync(results2b, "utf8"));
    expect(jres2.judge.config_source).toBe("judge.config_dir");
    expect(jres2.judge.config_dir).toBe(judgeConfigDir);
    const jlogs2 = readStubLog(judgeLog2);
    expect(jlogs2.length).toBe(4);
    for (const l of jlogs2) {
      expect(l.env.OPENCODE_CONFIG_DIR).toBe(judgeConfigDir);
      expect(l.env.XDG_CONFIG_HOME).toBe(noAgentXdg);
      expect(l.agentFound).toBe(true);
      expect(norm(l.cwd).startsWith(`${realTmp}/pe-judge-`)).toBe(true);
      expect(norm(l.env.OPENCODE_DB).startsWith(`${realTmp}/pe-judge-`)).toBe(true);
      expect(l.env.XDG_DATA_HOME.startsWith(tmpdir())).toBe(true);
      expect(l.env.OPENCODE_SESSION_ID).toBeNull();
    }

    // judge.config_dir 指向不存在目录 → 明确失败
    const badConfigDirCfgPath = join(base, "config-judge-bad-config-dir.json");
    const badConfigDirCfg = JSON.parse(readFileSync(judgeCfg2Path, "utf8"));
    badConfigDirCfg.blind_pack.judge.config_dir = join(base, "no-such-config-dir");
    writeFileSync(badConfigDirCfgPath, JSON.stringify(badConfigDirCfg, null, 2));
    const rjBadDir = runScript(blindPackPath, [
      "--config",
      badConfigDirCfgPath,
      "--runs-dir",
      runsDir,
      "--out",
      join(base, "blind-pack-judge-bad-config-dir"),
      "--judge",
    ]);
    expect(rjBadDir.status).not.toBe(0);
    expect(String(rjBadDir.stderr)).toContain("judge.config_dir");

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
    expect(unavailable).toContain("OPENCODE_DB");
    expect(unavailable).toContain("配置目录继承用户默认 opencode 配置");
    expect(unavailable).not.toContain("XDG_CONFIG_HOME");
    expect(unavailable).not.toContain("xdg-config");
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

  test("gate 门禁接入：非 dry-run 缺 decision/无效 gate 拒绝、有效通过、dry-run 跳过并注明", () => {
    const minimal = (cfg: any) => {
      cfg.fixtures = cfg.fixtures.filter((f: any) => f.id === "csv-parse");
      cfg.arm_order = ["baseline"];
      cfg.repeats = 1;
      cfg.order = { mode: "sequential", seed: null };
    };
    const withStub = (name: string, mode = "pass") => {
      const logFile = join(base, `stub-${name}.log`);
      const cfg = makeConfig(name, (c) => {
        minimal(c);
        c.opencode.bin = join(fakeBin, "opencode");
        c.opencode.env = {
          ...c.opencode.env,
          STUB_MODE: mode,
          STUB_LOG: logFile,
          STUB_SESSION: `ses_${name}`,
        };
      });
      return { ...cfg, logFile };
    };

    // 1) 缺 decision（配置无 gates）：非 dry-run 拒绝，不写 run、不调模型
    const missing = makeConfig("gate-missing", (cfg) => {
      minimal(cfg);
      delete cfg.gates;
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: join(base, "stub-gate-missing.log") };
    });
    const missingRes = runPilot(missing.path);
    expect(missingRes.status).not.toBe(0);
    expect(String(missingRes.stderr)).toContain("gate-check");
    expect(String(missingRes.stderr)).toContain("--decision");
    expect(String(missingRes.stderr)).toContain("gates.decision_file");
    expect(String(missingRes.stderr)).toContain("gate_reviews");
    expect(existsSync(missing.runsDir)).toBe(false);
    expect(readStubLog(join(base, "stub-gate-missing.log")).length).toBe(0);

    // 1b) 默认配置形态 gates.decision_file=null：非 dry-run 同样拒绝，不能隐式回退 decision.example.json
    const defaultNull = makeConfig("gate-default-null", (cfg) => {
      minimal(cfg);
      cfg.gates = { ...(cfg.gates || {}), decision_file: null };
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = {
        ...cfg.opencode.env,
        STUB_MODE: "pass",
        STUB_LOG: join(base, "stub-gate-default-null.log"),
      };
    });
    const defaultNullRes = runPilot(defaultNull.path);
    expect(defaultNullRes.status).not.toBe(0);
    expect(String(defaultNullRes.stderr)).toContain("gate-check");
    expect(String(defaultNullRes.stderr)).toContain("--decision");
    expect(String(defaultNullRes.stderr)).toContain("gates.decision_file");
    expect(existsSync(defaultNull.runsDir)).toBe(false);
    expect(readStubLog(join(base, "stub-gate-default-null.log")).length).toBe(0);

    // 2) 无效 gate_reviews：非 dry-run 拒绝（CLI 与 config 两种来源）
    const invalidDoc = validDecisionDoc({ id: "decision.invalid" }) as any;
    invalidDoc.gate_reviews.gate_b_test_coverage_review.before_critique = " ";
    invalidDoc.gate_reviews.gate_c_design_impl_review_score.evidence_refs = [];
    const invalidPath = join(base, "decision-invalid.json");
    writeFileSync(invalidPath, JSON.stringify(invalidDoc, null, 2));

    const invalidCfg = makeConfig("gate-invalid", (cfg) => {
      minimal(cfg);
      cfg.gates = { ...(cfg.gates || {}), decision_file: invalidPath };
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: join(base, "stub-gate-invalid.log") };
    });
    const invalidRes = runPilot(invalidCfg.path);
    expect(invalidRes.status).not.toBe(0);
    expect(String(invalidRes.stderr)).toContain("gate-check FAIL");
    expect(String(invalidRes.stderr)).toContain("before_critique");
    expect(String(invalidRes.stderr)).toContain("evidence_refs");
    expect(existsSync(invalidCfg.runsDir)).toBe(false);
    expect(readStubLog(join(base, "stub-gate-invalid.log")).length).toBe(0);

    // 3) decision 文件缺失：清晰报错并拒绝
    const missingFileCfg = makeConfig("gate-missing-file", (cfg) => {
      minimal(cfg);
      cfg.gates = { decision_file: join(base, "no-such-decision.json") };
      cfg.opencode.bin = join(fakeBin, "opencode");
      cfg.opencode.env = { ...cfg.opencode.env, STUB_MODE: "pass", STUB_LOG: join(base, "stub-gate-missing-file.log") };
    });
    const missingFileRes = runPilot(missingFileCfg.path);
    expect(missingFileRes.status).not.toBe(0);
    expect(String(missingFileRes.stderr)).toContain("gate-check ERROR");
    expect(String(missingFileRes.stderr)).toContain("no-such-decision.json");
    expect(existsSync(missingFileCfg.runsDir)).toBe(false);

    // 4) 有效 decision：配置相对路径按 config 所在目录解析；通过并写 manifest.gate_check
    mkdirSync(join(base, "decisions"), { recursive: true });
    const relativeDecisionPath = join(base, "decisions", "valid.json");
    writeFileSync(relativeDecisionPath, JSON.stringify(validDecisionDoc({ id: "decision.relative" }), null, 2));
    const valid = withStub("gate-valid");
    valid.cfg.gates = { ...(valid.cfg.gates || {}), decision_file: "decisions/valid.json" };
    writeFileSync(valid.path, JSON.stringify(valid.cfg, null, 2));
    const validRes = runPilot(valid.path);
    expect(validRes.status).toBe(0);
    const validRuns = readRuns(valid.runsDir);
    expect(validRuns.length).toBe(1);
    expect(validRuns[0].manifest.status).toBe("pass");
    expect(validRuns[0].manifest.gate_check.status).toBe("passed");
    expect(validRuns[0].manifest.gate_check.required).toBe(true);
    expect(validRuns[0].manifest.gate_check.decision_file).toBe(relativeDecisionPath);
    expect(validRuns[0].manifest.gate_check.decision_id).toBe("decision.relative");
    expect(validRuns[0].manifest.gate_check.decision_sha).toBe(sha256(readFileSync(relativeDecisionPath, "utf8")));
    expect(readStubLog(valid.logFile).length).toBe(1);

    // 5) --decision CLI 覆盖配置：配置无效 + CLI 有效 → 通过；配置有效 + CLI 无效 → 拒绝
    const cliOverride = withStub("gate-cli-override");
    cliOverride.cfg.gates = { ...(cliOverride.cfg.gates || {}), decision_file: invalidPath };
    writeFileSync(cliOverride.path, JSON.stringify(cliOverride.cfg, null, 2));
    const cliOverrideRes = runPilot(cliOverride.path, ["--decision", relativeDecisionPath]);
    expect(cliOverrideRes.status).toBe(0);
    expect(readRuns(cliOverride.runsDir)[0].manifest.gate_check.status).toBe("passed");

    const cliBad = withStub("gate-cli-bad");
    cliBad.cfg.gates = { ...(cliBad.cfg.gates || {}), decision_file: relativeDecisionPath };
    writeFileSync(cliBad.path, JSON.stringify(cliBad.cfg, null, 2));
    const cliBadRes = runPilot(cliBad.path, ["--decision", invalidPath]);
    expect(cliBadRes.status).not.toBe(0);
    expect(String(cliBadRes.stderr)).toContain("gate-check FAIL");
    expect(existsSync(cliBad.runsDir)).toBe(false);
    expect(readStubLog(cliBad.logFile).length).toBe(0);

    // 5b) 默认 null + 显式 --decision 有效 → 通过（显式提供 decision 的合法路径）
    const defaultNullCli = withStub("gate-default-null-cli");
    defaultNullCli.cfg.gates = { ...(defaultNullCli.cfg.gates || {}), decision_file: null };
    writeFileSync(defaultNullCli.path, JSON.stringify(defaultNullCli.cfg, null, 2));
    const defaultNullCliRes = runPilot(defaultNullCli.path, ["--decision", relativeDecisionPath]);
    expect(defaultNullCliRes.status).toBe(0);
    const defaultNullCliRuns = readRuns(defaultNullCli.runsDir);
    expect(defaultNullCliRuns.length).toBe(1);
    expect(defaultNullCliRuns[0].manifest.gate_check.status).toBe("passed");
    expect(defaultNullCliRuns[0].manifest.gate_check.decision_file).toBe(relativeDecisionPath);
    expect(readStubLog(defaultNullCli.logFile).length).toBe(1);

    // 6) dry-run：缺 decision / 无效 decision 均允许跳过，输出与 manifest 注明 skipped_dry_run
    const dryMissing = makeConfig("gate-dry-missing", (cfg) => {
      minimal(cfg);
      delete cfg.gates;
    });
    const dryMissingRes = runPilot(dryMissing.path, ["--dry-run"]);
    expect(dryMissingRes.status).toBe(0);
    expect(`${dryMissingRes.stdout}${dryMissingRes.stderr}`).toContain("gate-check");
    expect(`${dryMissingRes.stdout}${dryMissingRes.stderr}`).toContain("skipped_dry_run");
    const dryMissingRuns = readRuns(dryMissing.runsDir);
    expect(dryMissingRuns.length).toBe(1);
    expect(dryMissingRuns[0].manifest.status).toBe("dry_run");
    expect(dryMissingRuns[0].manifest.gate_check.status).toBe("skipped_dry_run");
    expect(dryMissingRuns[0].manifest.gate_check.required).toBe(false);
    expect(dryMissingRuns[0].manifest.gate_check.decision_file).toBeNull();

    const dryInvalid = makeConfig("gate-dry-invalid", (cfg) => {
      minimal(cfg);
      cfg.gates = { decision_file: invalidPath };
    });
    const dryInvalidRes = runPilot(dryInvalid.path, ["--dry-run"]);
    expect(dryInvalidRes.status).toBe(0);
    const dryInvalidRuns = readRuns(dryInvalid.runsDir);
    expect(dryInvalidRuns.length).toBe(1);
    expect(dryInvalidRuns[0].manifest.status).toBe("dry_run");
    expect(dryInvalidRuns[0].manifest.gate_check.status).toBe("skipped_dry_run");
    expect(dryInvalidRuns[0].manifest.gate_check.decision_file).toBe(invalidPath);
  });

  test("模板与样例字段齐全", () => {
    const manifestExample = JSON.parse(readFileSync(join(pilotDir, "manifest.example.json"), "utf8"));
    for (const k of requiredManifestKeys) expect(Object.prototype.hasOwnProperty.call(manifestExample, k)).toBe(true);
    for (const k of [
      "prompt_type",
      "config_arm_id",
      "config_snapshot",
      "config_snapshot_hash",
      "effective_agent",
      "effective_model",
      "effective_variant",
      "effective_model_spec",
      "requested_params",
      "param_records",
      "thinking",
      "prompt_pack_id",
      "prompt_pack_version",
      "prompt_pack_hash",
      "prompt_pack_status",
      "model_profile_source",
      "model_profile_base",
    ]) {
      expect(Object.prototype.hasOwnProperty.call(manifestExample, k)).toBe(true);
    }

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

    const pilotCfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
    expect(pilotCfg.gates.decision_file).toBeNull();
    expect(typeof pilotCfg.gates.notes).toBe("string");
    expect(pilotCfg.gates.notes).toContain("--decision");
    expect(pilotCfg.gates.notes).toContain("decision_file=null");
  });

  test("配置臂与 prompt_packs 样例：draft 结构、不设默认、param 支持能力显式配置", () => {
    const cfg = JSON.parse(readFileSync(repoConfigPath, "utf8"));
    expect(Array.isArray(cfg.config_arms)).toBe(true);
    expect(cfg.config_arms.length).toBeGreaterThan(0);
    expect(Array.isArray(cfg.config_arm_selection)).toBe(true);
    expect(cfg.config_arm_selection).toEqual([]);
    expect(typeof cfg.opencode.param_flags).toBe("object");
    expect(Array.isArray(cfg.opencode.param_flags)).toBe(false);
    expect(Object.keys(cfg.opencode.param_flags)).toEqual([]);
    expect(cfg.opencode.thinking_support).toBe("unsupported/recorded");
    expect(typeof cfg.opencode.thinking_note).toBe("string");
    expect(cfg.opencode.thinking_note).toContain("--thinking");

    const seen = new Set<string>();
    for (const ca of cfg.config_arms) {
      expect(typeof ca.id).toBe("string");
      expect(seen.has(ca.id)).toBe(false);
      seen.add(ca.id);
      expect(ca.status).toBe("draft");
      expect(Boolean(ca.base_arm) || Boolean(ca.type)).toBe(true);
      expect(typeof ca.agent).toBe("string");
      expect(typeof ca.model).toBe("string");
      expect(Object.prototype.hasOwnProperty.call(ca, "variant")).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(ca, "thinking")).toBe(true);
      expect(typeof ca.params).toBe("object");
      expect(Object.prototype.hasOwnProperty.call(ca, "prompt_pack")).toBe(true);
    }

    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    expect(Array.isArray(registry.prompt_packs)).toBe(true);
    expect(registry.prompt_packs.length).toBeGreaterThan(0);
    for (const p of registry.prompt_packs) {
      expect(typeof p.id).toBe("string");
      expect(p.status).toBe("draft");
      expect(typeof p.version).toBe("string");
      expect(typeof p.text).toBe("string");
      expect(p.text.length).toBeGreaterThan(0);
      expect(p.text.length).toBeLessThan(1000);
    }
    for (const ca of cfg.config_arms) {
      if (ca.prompt_pack) {
        expect(registry.prompt_packs.some((p: any) => p.id === ca.prompt_pack)).toBe(true);
      }
    }

    // 示例配置臂遵循 single-factor：相对 base_arm/opencode 默认仅改一个因子（组合臂必须在 notes 标明）
    const ids = cfg.config_arms.map((ca: any) => ca.id);
    expect(ids).toContain("cfg-baseline-recorded");
    expect(ids).toContain("cfg-variant-draft");
    expect(ids).toContain("cfg-prompt-pack-draft");
    expect(ids).not.toContain("cfg-variant-pack-draft");
    const defaults = {
      agent: cfg.opencode.agent,
      model: cfg.opencode.model,
      variant: cfg.opencode.variant ?? null,
      thinking: null,
      params: {},
      prompt_pack: null,
    };
    for (const ca of cfg.config_arms) {
      const base = ca.base_arm ? cfg.arms[ca.base_arm] : null;
      expect(base).toBeTruthy();
      const ref = {
        agent: base.agent ?? defaults.agent,
        model: base.model ?? defaults.model,
        variant: base.variant !== undefined ? base.variant : defaults.variant,
        thinking: base.thinking ?? defaults.thinking,
        params: base.params ?? defaults.params,
        prompt_pack: base.prompt_pack ?? defaults.prompt_pack,
      };
      const factors = [
        ca.agent !== ref.agent,
        ca.model !== ref.model,
        (ca.variant ?? null) !== (ref.variant ?? null),
        (ca.thinking ?? null) !== (ref.thinking ?? null),
        JSON.stringify(ca.params) !== JSON.stringify(ref.params),
        (ca.prompt_pack ?? null) !== (ref.prompt_pack ?? null),
      ];
      const changed = factors.filter(Boolean).length;
      if (changed > 1) {
        expect(String(ca.notes)).toContain("组合臂");
      } else {
        expect(changed).toBeLessThanOrEqual(1);
      }
    }
    const variantArm = cfg.config_arms.find((ca: any) => ca.id === "cfg-variant-draft");
    expect(variantArm.variant).toBe("draft-variant");
    expect(variantArm.prompt_pack).toBeNull();
    expect(variantArm.thinking).toBeNull();
    expect(variantArm.params).toEqual({});
    const packArm = cfg.config_arms.find((ca: any) => ca.id === "cfg-prompt-pack-draft");
    expect(packArm.prompt_pack).toBe("pack-draft-v0");
    expect(packArm.variant).toBeNull();
    expect(packArm.thinking).toBeNull();
    expect(packArm.params).toEqual({});

    // M3 pilot（Phase 5）配置臂：control / model / variant=max 单因素 + 异模型 judge；默认不变
    expect(cfg.opencode.model).toBe("leyantech/deepseek-v4.1-flash");
    expect(cfg.opencode.variant ?? null).toBeNull();
    expect(cfg.opencode.thinking_support).toBe("unsupported/recorded");
    expect(Object.prototype.hasOwnProperty.call(cfg, "prompt_packs")).toBe(false);
    const m3Control = cfg.config_arms.find((ca: any) => ca.id === "m3-control-flash");
    const m3Model = cfg.config_arms.find((ca: any) => ca.id === "m3-model-pro");
    const m3Variant = cfg.config_arms.find((ca: any) => ca.id === "m3-variant-max");
    expect(m3Control).toBeTruthy();
    expect(m3Model).toBeTruthy();
    expect(m3Variant).toBeTruthy();
    for (const arm of [m3Control, m3Model, m3Variant]) {
      expect(arm.status).toBe("draft");
      expect(arm.base_arm).toBe("baseline");
      expect(arm.agent).toBe("dabo-builder");
      expect(arm.thinking).toBeNull();
      expect(arm.params).toEqual({});
      expect(arm.prompt_pack).toBeNull();
      expect(String(arm.notes)).toContain("单因素");
    }
    expect(m3Control.model).toBe("leyantech/deepseek-v4.1-flash");
    expect(m3Control.variant).toBeNull();
    expect(m3Model.model).toBe("leyantech/deepseek-v4-pro");
    expect(m3Model.variant).toBeNull();
    expect(m3Variant.model).toBe("leyantech/deepseek-v4.1-flash");
    expect(m3Variant.variant).toBe("max");
    expect(String(m3Variant.notes)).toContain("不宣称 thinking-level");
    expect(String(m3Variant.notes)).toContain("unsupported/recorded");
    expect(String(m3Variant.notes)).toContain("不假装生效");
    expect(String(m3Model.notes)).toContain("仅改 model");
    expect(String(m3Variant.notes)).toContain("仅改 variant");
    // 相对默认仅单因子改动：control 0、model 1（model）、variant 1（variant）
    const m3Factors = (arm: any) => [
      arm.agent !== cfg.opencode.agent,
      arm.model !== cfg.opencode.model,
      (arm.variant ?? null) !== (cfg.opencode.variant ?? null),
      (arm.thinking ?? null) !== null,
      JSON.stringify(arm.params) !== "{}",
      (arm.prompt_pack ?? null) !== null,
    ];
    expect(m3Factors(m3Control).filter(Boolean).length).toBe(0);
    expect(m3Factors(m3Model).filter(Boolean).length).toBe(1);
    expect(m3Factors(m3Variant).filter(Boolean).length).toBe(1);
    // 盲评：rubric 保持 phase4；judge 使用异于被测 deepseek 臂的已验证可用模型
    expect(cfg.blind_pack.rubric_file).toBe("rubric-phase4.md");
    expect(cfg.blind_pack.judge.model).toBe("leyantech/glm-5.4");
    expect(cfg.blind_pack.judge.model).not.toBe(m3Control.model);
    expect(cfg.blind_pack.judge.model).not.toBe(m3Model.model);
    expect(cfg.blind_pack.judge.config_dir).toBeNull();
    expect(String(cfg.blind_pack.judge.notes)).toContain("尚未实跑");
    expect(String(cfg.blind_pack.judge.notes)).toContain("不伪造");
    expect(cfg.config_arm_selection).toEqual([]);
  });

  test("config_arms dry-run 矩阵：model_profile 覆盖、variant 拼接、不支持 params 记录、prompt_pack 注入/hash、config 快照", () => {
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const pack = registry.prompt_packs.find((p: any) => p.id === "pack-draft-v0");
    expect(pack).toBeTruthy();
    const packHash = sha256(JSON.stringify({ id: pack.id, version: pack.version, text: pack.text }));
    const taskText = readFileSync(taskPath, "utf8");
    const conciseBundle = registry.bundles.find((b: any) => b.id === "concise-v0");
    const conciseAdded = conciseBundle.entry_ids
      .map((id: string) => registry.entries.find((e: any) => e.id === id).text)
      .join("\n");

    const dryLog = join(base, "stub-config-arms-dry.log");
    const { path, runsDir } = makeConfig("config-arms-dry", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "csv-parse");
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.config_arms = [
        {
          id: "cfg-variant-pack",
          status: "draft",
          type: "model_profile",
          base_arm: "baseline",
          agent: "cfg-agent-a",
          model: "provider/model-a",
          variant: "variant-a",
          thinking: "thinking-high",
          params: { temperature: 0.25, top_p: 0.95 },
          prompt_pack: "pack-draft-v0",
        },
        {
          id: "cfg-concise-default",
          status: "draft",
          base_arm: "concise",
          agent: "cfg-agent-b",
          model: "provider/model-b",
          variant: null,
          thinking: null,
          params: {},
          prompt_pack: null,
        },
        {
          id: "cfg-standalone",
          status: "draft",
          type: "model_profile",
          agent: "cfg-agent-c",
          model: "provider/model-c",
          variant: null,
          thinking: null,
          params: {},
          prompt_pack: "pack-draft-v0",
        },
      ];
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = { ...c.opencode.env, STUB_LOG: dryLog };
    });
    const res = runPilot(path, [
      "--dry-run",
      "--config-arms",
      "cfg-variant-pack,cfg-concise-default,cfg-standalone",
    ]);
    expect(res.status).toBe(0);
    expect(existsSync(dryLog)).toBe(false); // dry-run 不调用模型
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(3);
    const ordered = runs.slice().sort((a, b) => a.manifest.plan_index - b.manifest.plan_index);
    expect(ordered.map((r) => r.manifest.arm)).toEqual(["cfg-variant-pack", "cfg-concise-default", "cfg-standalone"]);
    for (const r of ordered) {
      expect(r.manifest.status).toBe("dry_run");
      expect(r.manifest.gate_check.status).toBe("skipped_dry_run");
      expect(r.manifest.plan_size).toBe(3);
    }

    const variantRun = ordered[0];
    const vm = variantRun.manifest;
    expect(vm.arm_type).toBe("model_profile");
    expect(vm.prompt_type).toBe("task_only");
    expect(vm.config_arm_id).toBe("cfg-variant-pack");
    expect(vm.config_snapshot).toBeTruthy();
    expect(vm.config_snapshot.config_arm_id).toBe("cfg-variant-pack");
    expect(vm.config_snapshot.resolved.effective_model_spec).toBe("provider/model-a#variant-a");
    expect(vm.config_snapshot_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(vm.config_snapshot_hash).toBe(sha256(JSON.stringify(vm.config_snapshot)));
    expect(vm.effective_agent).toBe("cfg-agent-a");
    expect(vm.effective_model).toBe("provider/model-a");
    expect(vm.effective_variant).toBe("variant-a");
    expect(vm.effective_model_spec).toBe("provider/model-a#variant-a");
    expect(vm.model_profile).toBe("config_arm:cfg-variant-pack");
    expect(vm.model_profile_source).toBe("config_arm");
    expect(vm.model_profile_base).toBe("baseline-opencode");
    expect(vm.config_snapshot.resolved.model_profile).toBe("config_arm:cfg-variant-pack");
    expect(vm.config_snapshot.resolved.model_profile_source).toBe("config_arm");
    expect(vm.config_snapshot.resolved.model_profile_base).toBe("baseline-opencode");
    expect(vm.agent).toBe("cfg-agent-a");
    expect(vm.model).toBe("provider/model-a");
    expect(vm.requested_params).toEqual({ temperature: 0.25, top_p: 0.95 });
    expect(vm.param_records.length).toBe(2);
    for (const rec of vm.param_records) {
      expect(rec.status).toBe("unsupported/recorded");
      expect(rec.supported).toBe(false);
      expect(rec.applied).toBe(false);
      expect(rec.flag).toBeUndefined();
    }
    expect(vm.thinking.requested).toBe("thinking-high");
    expect(vm.thinking.applied).toBe(false);
    expect(vm.thinking.status).toBe("unsupported/recorded");
    expect(vm.prompt_pack_id).toBe("pack-draft-v0");
    expect(vm.prompt_pack_version).toBe("0.1");
    expect(vm.prompt_pack_status).toBe("draft");
    expect(vm.prompt_pack_hash).toBe(packHash);
    expect(vm.bundle_id).toBeNull();
    expect(readFileSync(join(variantRun.dir, "prompt.txt"), "utf8")).toBe(`${taskText}\n\n${pack.text}`);

    const conciseRun = ordered[1];
    const cm = conciseRun.manifest;
    expect(cm.arm_type).toBe("task_plus_bundle");
    expect(cm.prompt_type).toBe("task_plus_bundle");
    expect(cm.config_arm_id).toBe("cfg-concise-default");
    expect(cm.config_snapshot.resolved.base_arm).toBe("concise");
    expect(cm.bundle_id).toBe("concise-v0");
    expect(cm.effective_model_spec).toBe("provider/model-b");
    expect(cm.effective_variant).toBeNull();
    expect(cm.prompt_pack_id).toBeNull();
    expect(cm.prompt_pack_hash).toBeNull();
    expect(readFileSync(join(conciseRun.dir, "prompt.txt"), "utf8")).toBe(`${taskText}\n\n${conciseAdded}`);

    const standaloneRun = ordered[2];
    const sm = standaloneRun.manifest;
    expect(sm.arm_type).toBe("model_profile");
    expect(sm.prompt_type).toBe("task_only");
    expect(sm.config_arm_id).toBe("cfg-standalone");
    expect(sm.config_snapshot.resolved.base_arm).toBeNull();
    expect(sm.bundle_id).toBeNull();
    expect(sm.effective_agent).toBe("cfg-agent-c");
    expect(sm.effective_model_spec).toBe("provider/model-c");
    expect(sm.model_profile).toBe("config_arm:cfg-standalone");
    expect(sm.model_profile_source).toBe("config_arm");
    expect(sm.model_profile_base).toBe("baseline-opencode");
    expect(sm.prompt_pack_hash).toBe(packHash);
    expect(readFileSync(join(standaloneRun.dir, "prompt.txt"), "utf8")).toBe(`${taskText}\n\n${pack.text}`);

    const bad = runPilot(path, ["--dry-run", "--config-arms", "no-such-config-arm"]);
    expect(bad.status).not.toBe(0);
    expect(String(bad.stderr)).toContain("no-such-config-arm");
  });

  test("config_arms 配置选择：opencode --agent/--model#variant 生效、params 不传、prompt_pack 注入、manifest 记录", () => {
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const pack = registry.prompt_packs.find((p: any) => p.id === "pack-draft-v0");
    const packHash = sha256(JSON.stringify({ id: pack.id, version: pack.version, text: pack.text }));
    const taskText = readFileSync(taskPath, "utf8");
    const logFile = join(base, "stub-config-arms-run.log");
    const { path, runsDir } = makeConfig("config-arms-run", (c) => {
      c.fixtures = c.fixtures.filter((f: any) => f.id === "csv-parse");
      c.repeats = 1;
      c.order = { mode: "sequential", seed: null };
      c.config_arms = [
        {
          id: "cfg-run",
          status: "draft",
          type: "model_profile",
          base_arm: "baseline",
          agent: "cfg-agent-run",
          model: "provider/model-run",
          variant: "variant-run",
          thinking: "thinking-high",
          params: { temperature: 0.3, top_p: 0.8 },
          prompt_pack: "pack-draft-v0",
        },
      ];
      c.config_arm_selection = ["cfg-run"];
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = {
        ...c.opencode.env,
        STUB_MODE: "pass",
        STUB_LOG: logFile,
        STUB_SESSION: "ses_cfg_run",
      };
    });
    const res = runPilot(path);
    expect(res.status).toBe(0);
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(1);
    const m = runs[0].manifest;
    expect(m.status).toBe("pass");
    expect(m.gate_check.status).toBe("passed");
    expect(m.config_arm_id).toBe("cfg-run");
    expect(m.config_snapshot).toBeTruthy();
    expect(m.config_snapshot_hash).toBe(sha256(JSON.stringify(m.config_snapshot)));
    expect(m.model_profile).toBe("config_arm:cfg-run");
    expect(m.model_profile_source).toBe("config_arm");
    expect(m.model_profile_base).toBe("baseline-opencode");
    expect(m.effective_model_spec).toBe("provider/model-run#variant-run");
    expect(m.prompt_pack_id).toBe("pack-draft-v0");
    expect(m.prompt_pack_hash).toBe(packHash);
    expect(m.prompt_sha).toBe(sha256(`${taskText}\n\n${pack.text}`));
    expect(m.requested_params).toEqual({ temperature: 0.3, top_p: 0.8 });
    expect(m.param_records.map((r: any) => r.status)).toEqual(["unsupported/recorded", "unsupported/recorded"]);
    expect(m.thinking.requested).toBe("thinking-high");
    expect(m.thinking.applied).toBe(false);

    const logs = readStubLog(logFile);
    expect(logs.length).toBe(1);
    const argv: string[] = logs[0].argv;
    expect(argv[argv.indexOf("--agent") + 1]).toBe("cfg-agent-run");
    expect(argv[argv.indexOf("--model") + 1]).toBe("provider/model-run#variant-run");
    expect(argv).not.toContain("--thinking");
    expect(argv.join(" ")).not.toContain("temperature");
    expect(argv.join(" ")).not.toContain("top_p");
    expect(argv[argv.length - 1]).toBe(`${taskText}\n\n${pack.text}`);
  });

  test("M3 pilot：--dry-run --config-arms m3-* --fixtures root-cause-readonly --repeats 2 生成 3 臂×2 重复=6 条矩阵且不调模型", () => {
    const logFile = join(base, "stub-m3-pilot-dry.log");
    const { path, runsDir } = makeConfig("m3-pilot-dry", (c) => {
      c.repeats = 2;
      c.order = { mode: "sequential", seed: null };
      c.opencode.bin = join(fakeBin, "opencode");
      c.opencode.env = { ...c.opencode.env, STUB_LOG: logFile };
    });
    const res = runPilot(path, [
      "--dry-run",
      "--config-arms",
      "m3-control-flash,m3-model-pro,m3-variant-max",
      "--fixtures",
      "root-cause-readonly",
      "--repeats",
      "2",
    ]);
    expect(res.status).toBe(0);
    expect(String(res.stdout)).toContain("summary runs=6");
    expect(existsSync(logFile)).toBe(false); // dry-run 不调用模型
    const runs = readRuns(runsDir);
    expect(runs.length).toBe(6);
    const ordered = runs.slice().sort((a, b) => a.manifest.plan_index - b.manifest.plan_index);
    expect(ordered.map((r) => r.manifest.arm)).toEqual([
      "m3-control-flash",
      "m3-model-pro",
      "m3-variant-max",
      "m3-control-flash",
      "m3-model-pro",
      "m3-variant-max",
    ]);
    expect(ordered.map((r) => r.manifest.fixture_rep)).toEqual([1, 1, 1, 2, 2, 2]);
    expect(new Set(ordered.map((r) => r.manifest.fixture))).toEqual(new Set(["root-cause-readonly"]));
    const taskText = readFileSync(rootCauseTaskPath, "utf8");
    for (const r of ordered) {
      const m = r.manifest;
      expect(m.status).toBe("dry_run");
      expect(m.dry_run).toBe(true);
      expect(m.gate_check.status).toBe("skipped_dry_run");
      expect(m.plan_size).toBe(6);
      expect(m.effective_agent).toBe("dabo-builder");
      expect(m.model_profile).toMatch(/^config_arm:m3-/);
      expect(m.model_profile_source).toBe("config_arm");
      expect(m.model_profile_base).toBe("baseline-opencode");
      expect(m.prompt_pack_id).toBeNull();
      expect(m.prompt_pack_hash).toBeNull();
      expect(m.requested_params).toEqual({});
      expect(m.param_records).toEqual([]);
      expect(m.thinking.requested).toBeNull();
      expect(m.thinking.applied).toBe(false);
      expect(m.thinking.status).toBe("not_set");
      expect(m.config_snapshot).toBeTruthy();
      expect(m.config_snapshot_hash).toBe(sha256(JSON.stringify(m.config_snapshot)));
      expect(m.config_snapshot.resolved.effective_model_spec).toBe(m.effective_model_spec);
      expect(readFileSync(join(r.dir, "prompt.txt"), "utf8")).toBe(taskText);
    }
    const rep1 = ordered.filter((r) => r.manifest.fixture_rep === 1).map((r) => r.manifest);
    const byArm = Object.fromEntries(rep1.map((m) => [m.arm, m]));
    expect(byArm["m3-control-flash"].effective_model).toBe("leyantech/deepseek-v4.1-flash");
    expect(byArm["m3-control-flash"].effective_variant).toBeNull();
    expect(byArm["m3-control-flash"].effective_model_spec).toBe("leyantech/deepseek-v4.1-flash");
    expect(byArm["m3-model-pro"].effective_model).toBe("leyantech/deepseek-v4-pro");
    expect(byArm["m3-model-pro"].effective_variant).toBeNull();
    expect(byArm["m3-model-pro"].effective_model_spec).toBe("leyantech/deepseek-v4-pro");
    expect(byArm["m3-variant-max"].effective_model).toBe("leyantech/deepseek-v4.1-flash");
    expect(byArm["m3-variant-max"].effective_variant).toBe("max");
    expect(byArm["m3-variant-max"].effective_model_spec).toBe("leyantech/deepseek-v4.1-flash#max");
  }, 45000);
});
