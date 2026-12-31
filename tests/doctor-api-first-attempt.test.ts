import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { apiFirstAttemptCheck } from "../src/doctor";

// collab.api_first_attempt：opencode-api 首投（attempt=1）健康度。
// 固定 now 的纯函数 + 按 UTC 日期命名文件 → 不依赖系统时间/本地时区。
const NOW = new Date("2026-12-31T12:00:00Z");
const TODAY = "20261231";
let root: string;
let savedRoot: string | undefined;
let savedDataDir: string | undefined;

type RowOpt = { ts?: string; ok?: boolean; code?: string; attempt?: number };
function row(o: RowOpt = {}) {
  const r: any = {
    msg_id: "m-x", to: "ses_x", kind: "notify", channel: "opencode-api",
    attempt: o.attempt ?? 1, ok: o.ok !== false,
    ts: o.ts ?? NOW.toISOString(),
  };
  if (o.code) r.code = o.code;
  return JSON.stringify(r) + "\n";
}
function writeLog(day: string, lines: string[]) {
  const dir = join(root, "collab", "log");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `deliver-${day}.jsonl`), lines.join(""));
}
const call = (now: Date = NOW) => apiFirstAttemptCheck({ root, now });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-dr-api-"));
  savedRoot = process.env.DIA_ROOT;
  savedDataDir = process.env.DIA_DATA_DIR;
  process.env.DIA_ROOT = root;      // defaultMsg.status 也读 paths.diaHome()
  delete process.env.DIA_DATA_DIR;
});
afterEach(() => {
  if (savedRoot === undefined) delete process.env.DIA_ROOT; else process.env.DIA_ROOT = savedRoot;
  if (savedDataDir !== undefined) process.env.DIA_DATA_DIR = savedDataDir;
  rmSync(root, { recursive: true, force: true });
});

describe("collab.api_first_attempt", () => {
  test("无日志目录 / 无样本 → ok（不报红）", () => {
    const c = call();
    expect(c.name).toBe("collab.api_first_attempt");
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("无 opencode-api 首投样本");
  });

  test("全成功 → ok，detail 给成功率", () => {
    writeLog(TODAY, [row(), row(), row(), row(), row()]);
    const c = call();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("5/5 全成功");
  });

  test("E_API_BUSY（接收方忙 409）不算失败：5 ok + 6 busy 仍 ok", () => {
    writeLog(TODAY, [row(), row(), row(), row(), row(), ...Array.from({ length: 6 }, () => row({ ok: false, code: "E_API_BUSY" }))]);
    const c = call();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("5/5 全成功");
  });

  test("E_API_SPAWN 是硬配置错误：9 ok + 1 spawn 不被成功率稀释 → warn", () => {
    writeLog(TODAY, [...Array.from({ length: 9 }, () => row()), row({ ok: false, code: "E_API_SPAWN" })]);
    const c = call();
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("E_API_SPAWN 1 次");
    expect(c.detail).toContain("首投 ok 9/10");
  });

  test("软失败比例 <80% → warn（n≥5），列 top code", () => {
    writeLog(TODAY, [row(), row(), row({ ok: false, code: "E_API_TIMEOUT" }), row({ ok: false, code: "E_API_TIMEOUT" }), row({ ok: false, code: "E_API_TIMEOUT" }), row({ ok: false, code: "E_API_TIMEOUT" })]);
    const c = call();
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("2/6");
    expect(c.detail).toContain("E_API_TIMEOUT 4");
  });

  test("80% 边界（4/5）→ ok；样本不足（2 条全在失败）→ ok 但 detail 写明", () => {
    writeLog("20261230", [row({ ts: "2026-12-30T01:00:00Z" }), row({ ts: "2026-12-30T02:00:00Z" }), row({ ts: "2026-12-30T03:00:00Z" }), row({ ts: "2026-12-30T04:00:00Z" }), row({ ts: "2026-12-30T05:00:00Z", ok: false, code: "E_API_TIMEOUT" })]);
    // 2026-12-30 的行不在最近 24h（NOW-24h = 12-30T12:00Z）→ 用 NOW 当天构造
    writeLog(TODAY, [row(), row(), row(), row(), row({ ok: false, code: "E_API_TIMEOUT" })]);
    const c1 = call();
    expect(c1.status).toBe("ok");
    expect(c1.detail).toContain("4/5");
    const root2 = mkdtempSync(join(tmpdir(), "dia-dr-api2-"));
    try {
      mkdirSync(join(root2, "collab", "log"), { recursive: true });
      writeFileSync(join(root2, "collab", "log", `deliver-${TODAY}.jsonl`), row({ ok: false, code: "E_API_TIMEOUT" }) + row({ ok: false, code: "E_API_TIMEOUT" }));
      const c2 = apiFirstAttemptCheck({ root: root2, now: NOW });
      expect(c2.status).toBe("ok");
      expect(c2.detail).toContain("样本不足");
      expect(c2.detail).toContain("E_API_TIMEOUT");
    } finally { rmSync(root2, { recursive: true, force: true }); }
  });

  test("窗口：昨天的失败不触发（只看最近 24h），但 7d 背景提到；8 天前文件忽略", () => {
    writeLog("20261229", [row({ ts: "2026-12-29T01:00:00Z", ok: false, code: "E_API_SPAWN" })]);
    writeLog(TODAY, []);
    const c = call();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("无 opencode-api 首投样本");
    expect(c.detail).toContain("含 E_API_SPAWN 1");
    // 8 天前（12-23，超 7 日窗口）不计入背景
    const root3 = mkdtempSync(join(tmpdir(), "dia-dr-api3-"));
    try {
      mkdirSync(join(root3, "collab", "log"), { recursive: true });
      writeFileSync(join(root3, "collab", "log", "deliver-20261223.jsonl"), row({ ts: "2026-12-23T01:00:00Z", ok: false, code: "E_API_SPAWN" }));
      writeFileSync(join(root3, "collab", "log", "deliver-bad.jsonl"), row());
      const c3 = apiFirstAttemptCheck({ root: root3, now: NOW });
      expect(c3.status).toBe("ok");
      expect(c3.detail).not.toContain("E_API_SPAWN");
      expect(c3.detail).not.toContain("近7d");
    } finally { rmSync(root3, { recursive: true, force: true }); }
  });

  test("损坏行 / 缺字段 / attempt≠1 忽略不抛错", () => {
    writeLog(TODAY, ["{bad json\n", JSON.stringify({ ts: NOW.toISOString() }) + "\n", row({ attempt: 2 }), row(), row()]);
    const c = call();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("2/2 全成功");
    expect(c.detail).toContain("损坏行 1");
  });

  test("dia-msg 未启用 → skip（即使有失败日志也不报红）", () => {
    writeLog(TODAY, [row({ ok: false, code: "E_API_SPAWN" })]);
    mkdirSync(join(root, "collab"), { recursive: true });
    writeFileSync(join(root, "collab", "config.json"), JSON.stringify({ schema: 1, enabled: false, disabled_personas: [] }));
    const c = call();
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("dia-msg 未启用");
  });
});

describe("doctor CLI 挂载", () => {
  const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
  test("doctor --json 含 collab.api_first_attempt；--core 排除 collab*", () => {
    const home = mkdtempSync(join(tmpdir(), "dia-dr-api-home-"));
    try {
      const env = {
        ...process.env,
        HOME: home, DIA_ROOT: root, DIA_JOB_ROOT: join(root, "job"), DIA_JOB_NO_LAUNCHD: "1",
        DIA_DEPS_FILE: join(root, "deps.jsonl"), DIA_OPENCODE_AGENTS_DIR: join(home, ".config/opencode/agents"),
        DIA_CACHE_DIR: join(root, "cache"), DIA_OPENCODE_CONFIG: join(home, "opencode.json"),
        DIA_MSG_OPENCODE_API: "off",
      } as Record<string, string>;
      writeFileSync(join(root, "deps.jsonl"), "");
      const r = spawnSync("bun", [cli, "doctor", "--json"], { encoding: "utf8", env });
      const j = JSON.parse(r.stdout);
      const names = j.checks.map((c: any) => c.name);
      expect(names).toContain("collab.api_first_attempt");
      const rc = spawnSync("bun", [cli, "doctor", "--json", "--core"], { encoding: "utf8", env });
      const jc = JSON.parse(rc.stdout);
      expect(jc.checks.map((c: any) => c.name)).not.toContain("collab.api_first_attempt");
    } finally { rmSync(home, { recursive: true, force: true }); }
  }, 20000);
});
